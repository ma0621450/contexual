import { randomBytes } from 'crypto';
import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  MembershipRole,
  OrganizationDeletionStatus,
  Prisma,
  SessionAssurance,
} from '@contexual/database';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { lockUserRow } from '../database/lock-user';
import { PrismaService } from '../database/prisma.service';
import type { AuthUser } from '../auth/auth.types';

const ENFORCEMENT_ACTION = 'organization.mfa_enforcement_changed';

export type OrganizationMfaStatus = {
  enforceMfa: boolean;
  activeMemberCount: number;
  confirmedMemberCount: number;
  unenrolledMemberCount: number;
  canEnable: boolean;
  reason: string | null;
  reasonCode: 'organization_suspended' | 'no_eligible_admin' | null;
};

type PolicyErrorCode =
  | 'impersonation_forbidden'
  | 'insufficient_role'
  | 'organization_suspended'
  | 'mfa_assurance_required'
  | 'no_eligible_admin'
  | 'stale_organization';

/**
 * Organization enforcement settings. The active organization comes from the
 * authenticated session. Membership, assurance, and eligibility are read
 * again under the actor user lock and the organization row lock.
 */
@Injectable()
export class OrganizationMfaPolicyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditOutbox: AuditOutboxService,
  ) {}

  async read(
    actor: AuthUser,
    organizationId: string,
  ): Promise<OrganizationMfaStatus> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, enforceMfa: true },
    });
    if (!organization) {
      this.fail('stale_organization', 'Organization is no longer available');
    }
    await this.assertActiveAdmin(actor.id, organizationId);

    const [members, suspendedOrganization] = await Promise.all([
      this.prisma.membership.findMany({
        where: { organizationId, suspended: false },
        select: { userId: true, role: true },
      }),
      this.deletionInProgress(this.prisma, organizationId),
    ]);
    const confirmed = await this.prisma.userMfa.findMany({
      where: {
        userId: { in: members.map((member) => member.userId) },
        totpConfirmedAt: { not: null },
      },
      select: { userId: true },
    });
    const confirmedIds = new Set(confirmed.map((row) => row.userId));
    const confirmedMemberCount = members.filter((member) =>
      confirmedIds.has(member.userId),
    ).length;
    const eligibleAdmin = members.some(
      (member) =>
        member.role === MembershipRole.ADMIN && confirmedIds.has(member.userId),
    );
    const block = this.enableBlock(suspendedOrganization, eligibleAdmin);

    return {
      enforceMfa: organization.enforceMfa,
      activeMemberCount: members.length,
      confirmedMemberCount,
      unenrolledMemberCount: members.length - confirmedMemberCount,
      canEnable: block === null,
      reason: block?.reason ?? null,
      reasonCode: block?.code ?? null,
    };
  }

  async enable(
    actor: AuthUser,
    organizationId: string,
    requestId?: string,
  ): Promise<{ ok: true; enforceMfa: true; changed: boolean }> {
    const changed = await this.change(actor, organizationId, true, requestId);
    return { ok: true, enforceMfa: true, changed };
  }

  async disable(
    actor: AuthUser,
    organizationId: string,
    requestId?: string,
  ): Promise<{ ok: true; enforceMfa: false; changed: boolean }> {
    const changed = await this.change(actor, organizationId, false, requestId);
    return { ok: true, enforceMfa: false, changed };
  }

  private async change(
    actor: AuthUser,
    organizationId: string,
    next: boolean,
    requestId: string | undefined,
  ): Promise<boolean> {
    this.assertNotImpersonated(actor);
    if (!actor.sessionId) {
      this.fail(
        'mfa_assurance_required',
        'Confirm your authenticator before changing MFA enforcement',
      );
    }
    const sessionId = actor.sessionId;

    const outcome = await this.prisma.$transaction(
      async (tx) => {
        await lockUserRow(tx, actor.id);
        const membership = await this.lockMembership(
          tx,
          actor.id,
          organizationId,
        );
        const organization = await this.lockOrganization(tx, organizationId);
        if (!organization) {
          this.fail(
            'stale_organization',
            'Organization is no longer available',
          );
        }
        if (!membership || membership.suspended) {
          this.fail(
            'insufficient_role',
            'Only an active administrator can change MFA enforcement',
          );
        }
        if (membership.role !== MembershipRole.ADMIN) {
          this.fail(
            'insufficient_role',
            'Only an active administrator can change MFA enforcement',
          );
        }
        if (await this.deletionInProgress(tx, organizationId)) {
          this.fail(
            'organization_suspended',
            'This workspace is scheduled for deletion',
          );
        }
        await this.assertVerifiedSession(tx, actor.id, sessionId);
        if (organization.enforceMfa === next) {
          return { changed: false as const, outboxId: null };
        }
        if (next) {
          await this.assertActorCanEnable(tx, actor.id, organizationId);
        }

        const updated = await tx.organization.updateMany({
          where: { id: organizationId, enforceMfa: organization.enforceMfa },
          data: { enforceMfa: next },
        });
        if (updated.count !== 1) {
          this.fail(
            'stale_organization',
            'MFA enforcement changed before this request finished',
          );
        }

        const idempotencyKey = [
          ENFORCEMENT_ACTION,
          organizationId,
          organization.enforceMfa ? 'on' : 'off',
          next ? 'on' : 'off',
          randomBytes(16).toString('hex'),
        ].join(':');
        const stored = await tx.auditOutbox.create({
          data: {
            idempotencyKey,
            organizationId,
            actorId: actor.id,
            action: ENFORCEMENT_ACTION,
            details: {
              idempotencyKey,
              previous: organization.enforceMfa,
              next,
              changedAt: new Date().toISOString(),
              ...this.correlation(requestId),
            },
          },
        });
        return { changed: true as const, outboxId: stored.id };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    if (outcome.outboxId) {
      await this.auditOutbox.deliverByIds([outcome.outboxId]);
    }
    return outcome.changed;
  }

  private async assertActorCanEnable(
    tx: Prisma.TransactionClient,
    actorId: string,
    organizationId: string,
  ): Promise<void> {
    const actorMfa = await tx.userMfa.findUnique({
      where: { userId: actorId },
      select: { totpConfirmedAt: true },
    });
    const eligible = await tx.membership.count({
      where: {
        organizationId,
        role: MembershipRole.ADMIN,
        suspended: false,
        user: { mfa: { totpConfirmedAt: { not: null } } },
      },
    });
    if (actorMfa?.totpConfirmedAt == null || eligible < 1) {
      this.fail(
        'no_eligible_admin',
        'An active administrator with a confirmed authenticator is required',
      );
    }
  }

  private async assertVerifiedSession(
    tx: Prisma.TransactionClient,
    userId: string,
    sessionId: string,
  ): Promise<void> {
    const session = await tx.refreshToken.findUnique({
      where: { id: sessionId },
      select: {
        userId: true,
        assurance: true,
        revokedAt: true,
        expiresAt: true,
      },
    });
    if (
      !session ||
      session.userId !== userId ||
      session.revokedAt !== null ||
      session.expiresAt < new Date() ||
      session.assurance !== SessionAssurance.MFA_VERIFIED
    ) {
      this.fail(
        'mfa_assurance_required',
        'Confirm your authenticator before changing MFA enforcement',
      );
    }
  }

  private async assertActiveAdmin(
    userId: string,
    organizationId: string,
  ): Promise<void> {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { role: true, suspended: true },
    });
    if (
      !membership ||
      membership.suspended ||
      membership.role !== MembershipRole.ADMIN
    ) {
      this.fail(
        'insufficient_role',
        'Only an active administrator can view MFA enforcement',
      );
    }
  }

  private async deletionInProgress(
    db: Prisma.TransactionClient | PrismaService,
    organizationId: string,
  ): Promise<boolean> {
    const deletion = await db.organizationDeletionRequest.findFirst({
      where: {
        organizationId,
        status: {
          in: [
            OrganizationDeletionStatus.SCHEDULED,
            OrganizationDeletionStatus.PROCESSING,
          ],
        },
      },
      select: { id: true },
    });
    return deletion !== null;
  }

  private async lockMembership(
    tx: Prisma.TransactionClient,
    userId: string,
    organizationId: string,
  ): Promise<{ role: string; suspended: boolean } | null> {
    const rows = await tx.$queryRaw<
      Array<{ role: string; suspended: boolean }>
    >`
      SELECT "role"::text AS "role", "suspended"
      FROM "Membership"
      WHERE "userId" = ${userId} AND "organizationId" = ${organizationId}
      FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  private async lockOrganization(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<{ enforceMfa: boolean } | null> {
    const rows = await tx.$queryRaw<Array<{ enforceMfa: boolean }>>`
      SELECT "enforceMfa" FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE
    `;
    return rows[0] ?? null;
  }

  private enableBlock(
    suspendedOrganization: boolean,
    eligibleAdmin: boolean,
  ): {
    code: 'organization_suspended' | 'no_eligible_admin';
    reason: string;
  } | null {
    if (suspendedOrganization) {
      return {
        code: 'organization_suspended',
        reason: 'This workspace is scheduled for deletion',
      };
    }
    if (!eligibleAdmin) {
      return {
        code: 'no_eligible_admin',
        reason:
          'An active administrator with a confirmed authenticator is required',
      };
    }
    return null;
  }

  private correlation(requestId: string | undefined): { requestId?: string } {
    if (!requestId || !/^[A-Za-z0-9._:-]{1,80}$/.test(requestId)) return {};
    return { requestId };
  }

  private assertNotImpersonated(actor: AuthUser): void {
    if (actor.impersonation) {
      this.fail(
        'impersonation_forbidden',
        'Impersonation cannot change MFA enforcement',
      );
    }
  }

  private fail(code: PolicyErrorCode, message: string): never {
    const body = { code, message };
    if (
      code === 'impersonation_forbidden' ||
      code === 'mfa_assurance_required'
    ) {
      throw new UnauthorizedException(body);
    }
    if (code === 'stale_organization') {
      throw new NotFoundException(body);
    }
    throw new ForbiddenException(body);
  }
}
