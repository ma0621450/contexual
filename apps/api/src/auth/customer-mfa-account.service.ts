import { randomBytes } from 'crypto';
import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  MembershipRole,
  Prisma,
  type Prisma as PrismaTypes,
} from '@contexual/database';
import type { Response } from 'express';
import { AuditOutboxService } from '../audit/audit-outbox.service';
import { assertAuthenticatorRemovalAllowed } from '../customer-mfa/organization-mfa-invariant';
import { CustomerMfaService } from '../customer-mfa/customer-mfa.service';
import { lockUserRow } from '../database/lock-user';
import { PrismaService } from '../database/prisma.service';
import { MailService } from '../mail/mail.service';
import { UsersService } from '../users/users.service';
import { AuthCookieService } from './auth-cookie.service';
import { hashPassword, hashRefreshToken, verifyPassword } from './auth.utils';
import { getActiveMembership, type AuthUser } from './auth.types';

export type MfaProofMethod = 'totp' | 'recovery';

/**
 * Account-management and organization-admin recovery. Neither path accepts a
 * pending credential, and neither lets a member or an impersonation session
 * turn off someone else's authenticator.
 */
@Injectable()
export class CustomerMfaAccountService {
  private readonly logger = new Logger(CustomerMfaAccountService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly customerMfa: CustomerMfaService,
    private readonly cookies: AuthCookieService,
    private readonly mail: MailService,
    private readonly auditOutbox: AuditOutboxService,
  ) {}

  async disable(
    user: AuthUser,
    proof: { currentPassword?: string; code: string; method: MfaProofMethod },
    ip: string,
    res: Response,
    googleProof?: string,
  ) {
    this.assertNotImpersonated(user);
    const factors = await this.accountFactors(user.id);
    if (factors.hasChosenPassword) {
      await this.assertPassword(user.id, proof.currentPassword ?? '');
    } else if (!factors.googleSub) {
      throw new UnauthorizedException(
        'Account reauthentication is unavailable',
      );
    }
    await this.reserve(user.id, proof.method, ip);

    await this.prisma.$transaction(async (tx) => {
      await lockUserRow(tx, user.id);
      await assertAuthenticatorRemovalAllowed(tx, user.id);
      if (!factors.hasChosenPassword) {
        await this.consumeGoogleProof(tx, user.id, googleProof, 'mfa');
      }
      await this.requireFactor(tx, user.id, proof.code, proof.method);
      await this.customerMfa.clearAuthenticator(tx, user.id);
      await this.revokeUserSessions(tx, user.id);
    });

    await this.clearFailures(user.id, proof.method);
    this.cookies.clearAuthCookies(res);
    await this.customerMfa.recordAction(user.id, 'customer.mfa_disabled');
    const notified = await this.notifyDisabled(user);
    return {
      ok: true as const,
      disabled: true as const,
      requiresLogin: true as const,
      notified,
    };
  }

  async replaceRecoveryCodes(
    user: AuthUser,
    proof: { currentPassword?: string; code: string; method: MfaProofMethod },
    ip: string,
    googleProof?: string,
  ) {
    this.assertNotImpersonated(user);
    const factors = await this.accountFactors(user.id);
    if (factors.hasChosenPassword) {
      await this.assertPassword(user.id, proof.currentPassword ?? '');
    } else if (!factors.googleSub) {
      throw new UnauthorizedException(
        'Account reauthentication is unavailable',
      );
    }
    await this.reserve(user.id, proof.method, ip);

    const recoveryCodes = await this.prisma.$transaction(async (tx) => {
      if (!factors.hasChosenPassword) {
        await this.consumeGoogleProof(tx, user.id, googleProof, 'mfa');
      }
      await this.requireFactor(tx, user.id, proof.code, proof.method);
      return this.customerMfa.issueReplacementCodes(tx, user.id);
    });

    await this.clearFailures(user.id, proof.method);
    await this.customerMfa.recordAction(
      user.id,
      'customer.mfa_recovery_codes_replaced',
      { recoveryCodesIssued: recoveryCodes.length },
    );
    return { recoveryCodes };
  }

  /**
   * An organization admin can clear a teammate's authenticator when that
   * person has lost both the app and the recovery codes. The admin's own
   * password is required. The admin's session is not a substitute for the
   * teammate's factors, and this does not sign the admin in as that person.
   */
  async resetMember(actor: AuthUser, email: string, currentPassword: string) {
    this.assertNotImpersonated(actor);
    const membership = getActiveMembership(actor);
    if (!membership || membership.role !== MembershipRole.ADMIN) {
      throw new ForbiddenException(
        'You do not have permission to perform this action',
      );
    }

    await this.assertPassword(actor.id, currentPassword);
    const normalizedEmail = email.trim().toLowerCase();
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        const person = await tx.user.findUnique({
          where: { email: normalizedEmail },
          select: { id: true, email: true, name: true },
        });
        if (!person || person.id === actor.id) {
          if (person?.id === actor.id) {
            throw new ForbiddenException(
              'Use your authenticator settings to change your own MFA',
            );
          }
          throw new NotFoundException('Member not found');
        }
        // Sorted user locks stop two cross-resets from taking membership
        // locks in opposite orders and deadlocking.
        const lockedUserIds = [person.id, actor.id].sort();
        for (const userId of lockedUserIds) await lockUserRow(tx, userId);
        await tx.$queryRaw`
          SELECT "id" FROM "Membership" WHERE "userId" = ${person.id} FOR UPDATE
        `;
        const memberships = await tx.membership.findMany({
          where: { userId: person.id },
          select: {
            organizationId: true,
            organization: { select: { name: true } },
          },
        });
        if (memberships.length === 0) {
          throw new NotFoundException('Member not found');
        }
        const organizationIds = memberships.map((row) => row.organizationId);
        await tx.$queryRaw`
          SELECT "id" FROM "Membership"
          WHERE "userId" = ${actor.id}
            AND "organizationId" IN (${Prisma.join(organizationIds)})
          FOR UPDATE
        `;
        const actorMemberships = await tx.membership.findMany({
          where: {
            userId: actor.id,
            organizationId: { in: organizationIds },
            role: MembershipRole.ADMIN,
            suspended: false,
          },
          select: { organizationId: true },
        });
        const authorized = new Set(
          actorMemberships.map((row) => row.organizationId),
        );
        if (organizationIds.some((id) => !authorized.has(id))) {
          throw new ForbiddenException(
            'You must be an active admin of every workspace this person belongs to',
          );
        }
        await assertAuthenticatorRemovalAllowed(tx, person.id);
        await this.customerMfa.clearAuthenticator(tx, person.id);
        await this.revokeUserSessions(tx, person.id);
        const resetId = randomBytes(16).toString('hex');
        const organizations = memberships.map((row) => ({
          id: row.organizationId,
          name: row.organization.name,
        }));
        const outboxIds: string[] = [];
        for (const organization of organizations) {
          const idempotencyKey = `customer.mfa_reset_by_admin:${resetId}:${organization.id}`;
          const stored = await tx.auditOutbox.create({
            data: {
              idempotencyKey,
              organizationId: organization.id,
              actorId: actor.id,
              action: 'customer.mfa_reset_by_admin',
              details: {
                idempotencyKey,
                targetUserId: person.id,
                organizationId: organization.id,
                reset: true,
                notified: false,
              },
              // The file worker must not deliver this before the email
              // outcome is recorded. The request delivers it immediately
              // after that update. A crash before the update leaves
              // notified false, which does not claim the email succeeded.
              runAfter: new Date(Date.now() + 2 * 60 * 1000),
            },
          });
          outboxIds.push(stored.id);
        }
        return { user: person, organizations, outboxIds };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );

    const notified = await this.notifyReset(
      outcome.user,
      outcome.organizations.map((organization) => organization.name),
      actor.name,
    );
    await this.auditOutbox.noteNotification(outcome.outboxIds, notified);
    await this.auditOutbox.deliverByIds(outcome.outboxIds);
    return { ok: true as const, reset: true as const, notified };
  }

  /**
   * Lets a Google-linked account choose a local password. Legacy Google-only
   * accounts cannot be distinguished from password accounts that later linked
   * Google, so this does not change hasChosenPassword until the person
   * submits a password. An enrolled authenticator stays enrolled.
   */
  async choosePassword(
    user: AuthUser,
    input: { newPassword: string; code?: string; method?: MfaProofMethod },
    ip: string,
    res: Response,
    googleProof?: string,
  ) {
    this.assertNotImpersonated(user);
    const account = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { googleSub: true },
    });
    if (!account?.googleSub) {
      throw new ForbiddenException(
        'Google confirmation is not available for this account',
      );
    }
    const enrolled = await this.prisma.userMfa.findUnique({
      where: { userId: user.id },
      select: { totpConfirmedAt: true },
    });
    if (enrolled?.totpConfirmedAt) {
      if (!input.code || !input.method) {
        throw new UnauthorizedException(
          'A current authenticator or recovery code is required',
        );
      }
      await this.reserve(user.id, input.method, ip);
    }

    await this.prisma.$transaction(async (tx) => {
      await this.consumeGoogleProof(tx, user.id, googleProof, 'password_setup');
      if (enrolled?.totpConfirmedAt && input.code && input.method) {
        await this.requireFactor(tx, user.id, input.code, input.method);
      }
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: await hashPassword(input.newPassword),
          hasChosenPassword: true,
          passwordResetTokenHash: null,
          passwordResetTokenExpiresAt: null,
          sessionVersion: { increment: 1 },
        },
      });
      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    });

    if (enrolled?.totpConfirmedAt && input.method) {
      await this.clearFailures(user.id, input.method);
    }
    this.cookies.clearAuthCookies(res);
    return { ok: true as const, requiresLogin: true as const };
  }

  async revealRecoveryCodes(user: AuthUser) {
    this.assertNotImpersonated(user);
    if (!user.sessionId) {
      throw new NotFoundException('No recovery codes are waiting');
    }
    const recoveryCodes = await this.customerMfa.takeRecoveryReveal(
      user.id,
      user.sessionId,
    );
    if (!recoveryCodes) {
      throw new NotFoundException('No recovery codes are waiting');
    }
    return { recoveryCodes };
  }

  private assertNotImpersonated(user: AuthUser) {
    if (user.impersonation) {
      throw new ForbiddenException('Impersonation cannot change customer MFA');
    }
  }

  private async assertPassword(userId: string, currentPassword: string) {
    const passwordHash = await this.users.findPasswordHash(userId);
    if (
      !passwordHash ||
      !(await verifyPassword(currentPassword, passwordHash))
    ) {
      throw new UnauthorizedException('Current password is incorrect');
    }
  }

  private async reserve(userId: string, method: MfaProofMethod, ip: string) {
    if (method === 'recovery') {
      await this.customerMfa.reserveRecoveryAttempt(userId, ip);
      return;
    }
    await this.customerMfa.reserveTotpAttempt(userId, ip);
  }

  private async clearFailures(userId: string, method: MfaProofMethod) {
    if (method === 'recovery') {
      await this.customerMfa.clearRecoveryFailures(userId);
      return;
    }
    await this.customerMfa.clearTotpFailures(userId);
  }

  private async accountFactors(userId: string) {
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { hasChosenPassword: true, googleSub: true },
    });
    return {
      hasChosenPassword: account?.hasChosenPassword ?? true,
      googleSub: account?.googleSub ?? null,
    };
  }

  private async consumeGoogleProof(
    tx: PrismaTypes.TransactionClient,
    userId: string,
    token: string | undefined,
    purpose: 'mfa' | 'password_setup',
  ) {
    if (!token) {
      throw new UnauthorizedException('Google confirmation is required');
    }
    const consumed = await tx.mfaGoogleReauthProof.updateMany({
      where: {
        userId,
        tokenHash: hashRefreshToken(token),
        purpose,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { consumedAt: new Date() },
    });
    if (consumed.count !== 1) {
      throw new UnauthorizedException(
        'Google confirmation is invalid or expired',
      );
    }
  }

  private async requireFactor(
    tx: PrismaTypes.TransactionClient,
    userId: string,
    code: string,
    method: MfaProofMethod,
  ) {
    const accepted =
      method === 'recovery'
        ? await this.customerMfa.commitRecoveryCode(tx, userId, code)
        : await this.customerMfa.commitTotp(tx, userId, code);
    if (!accepted) {
      throw new UnauthorizedException(
        method === 'recovery'
          ? 'Invalid recovery code'
          : 'Invalid authentication code',
      );
    }
  }

  private async revokeUserSessions(
    tx: PrismaTypes.TransactionClient,
    userId: string,
  ) {
    await tx.user.update({
      where: { id: userId },
      data: { sessionVersion: { increment: 1 } },
    });
    await tx.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async notifyDisabled(user: AuthUser): Promise<boolean> {
    try {
      await this.mail.sendMfaDisabledNotice({
        to: user.email,
        name: user.name,
        idempotencyKey: `mfa-disabled:${user.id}:${randomBytes(8).toString('hex')}`,
      });
      return true;
    } catch (error) {
      this.logger.error(
        'Failed to notify the user that MFA was disabled',
        error instanceof Error ? error.stack : undefined,
      );
      return false;
    }
  }

  private async notifyReset(
    user: { id: string; email: string; name: string },
    organizationNames: string[],
    actorName: string,
  ): Promise<boolean> {
    try {
      await this.mail.sendMfaResetNotice({
        to: user.email,
        name: user.name,
        organizationNames,
        actorName,
        idempotencyKey: `mfa-admin-reset:${user.id}:${randomBytes(8).toString('hex')}`,
      });
      return true;
    } catch (error) {
      this.logger.error(
        'Failed to notify the user that an admin reset MFA',
        error instanceof Error ? error.stack : undefined,
      );
      return false;
    }
  }
}
