import { createHash } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  MembershipRole,
  OrganizationDeletionStatus,
  OrganizationExportJobStatus,
  Prisma,
} from '@contexual/database';
import { verifyPassword } from '../auth/auth.utils';
import { PrismaService } from '../database/prisma.service';

/** Seven days. A later phase may execute only after this instant. */
export const ORGANIZATION_DELETION_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const ACTIVE_EXPORT_STATUSES: OrganizationExportJobStatus[] = [
  OrganizationExportJobStatus.PENDING,
  OrganizationExportJobStatus.PROCESSING,
  OrganizationExportJobStatus.READY,
];

const ACTIVE_DELETION_STATUSES: OrganizationDeletionStatus[] = [
  OrganizationDeletionStatus.SCHEDULED,
  OrganizationDeletionStatus.PROCESSING,
];

export type OrganizationExportView = {
  id: string;
  status: OrganizationExportJobStatus;
  createdAt: Date;
  completedAt: Date | null;
  expiresAt: Date | null;
  byteSize: string | null;
};

export type OrganizationDeletionView = {
  id: string;
  status: OrganizationDeletionStatus;
  scheduledFor: Date;
  cancelledAt: Date | null;
  createdAt: Date;
};

type ExportRow = {
  id: string;
  status: OrganizationExportJobStatus;
  createdAt: Date;
  completedAt: Date | null;
  expiresAt: Date | null;
  byteSize: bigint | null;
};

type DeletionRow = {
  id: string;
  status: OrganizationDeletionStatus;
  scheduledFor: Date;
  cancelledAt: Date | null;
  createdAt: Date;
};

@Injectable()
export class OrganizationDataService {
  constructor(private readonly prisma: PrismaService) {}

  async requestExport(
    organizationId: string,
    userId: string,
  ): Promise<OrganizationExportView> {
    try {
      return await this.prisma.withTenant(organizationId, async (tx) => {
        await this.prepare(tx, organizationId, userId);
        const existing = await this.findActiveExport(tx, organizationId);
        if (existing) return toExport(existing);
        const job = await tx.organizationExportJob.create({
          data: {
            organizationId,
            requestedById: userId,
            status: OrganizationExportJobStatus.PENDING,
            runAfter: new Date(),
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            actorId: userId,
            action: 'organization.export_requested',
            details: {
              jobId: job.id,
              requestedAt: job.createdAt.toISOString(),
            },
          },
        });
        return toExport(job);
      });
    } catch (error) {
      if (!isUniqueConflict(error)) throw error;
      return this.readActiveExport(organizationId, userId);
    }
  }

  async getExport(
    organizationId: string,
    userId: string,
  ): Promise<OrganizationExportView | null> {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.prepare(tx, organizationId, userId);
      const job = await tx.organizationExportJob.findFirst({
        where: { organizationId },
        orderBy: { createdAt: 'desc' },
      });
      return job ? toExport(job) : null;
    });
  }

  /**
   * Fresh proof is the password check already used by change-password.
   * Google-only accounts are stored with a random password hash the person
   * never chose, and this API has no OAuth step-up. Those admins set a
   * password through the existing reset flow before scheduling deletion.
   * The current session is not treated as a second authentication.
   */
  async requestDeletion(
    organizationId: string,
    userId: string,
    slug: string,
    currentPassword: string,
  ): Promise<OrganizationDeletionView> {
    await this.assertCurrentPassword(userId, currentPassword);
    const confirmedSlug = slug.trim();
    if (!confirmedSlug) {
      throw new BadRequestException('Organization confirmation does not match');
    }

    try {
      return await this.prisma.withTenant(organizationId, async (tx) => {
        await this.prepare(tx, organizationId, userId);
        const organization = await tx.organization.findUnique({
          where: { id: organizationId },
          select: { slug: true },
        });
        if (!organization) {
          throw new NotFoundException('Organization not found');
        }
        if (organization.slug !== confirmedSlug) {
          throw new BadRequestException(
            'Organization confirmation does not match',
          );
        }
        const existing = await this.findActiveDeletion(tx, organizationId);
        if (existing) return toDeletion(existing);

        const scheduledFor = new Date(
          Date.now() + ORGANIZATION_DELETION_GRACE_MS,
        );
        const request = await tx.organizationDeletionRequest.create({
          data: {
            organizationId,
            requestedById: userId,
            status: OrganizationDeletionStatus.SCHEDULED,
            scheduledFor,
            runAfter: scheduledFor,
            confirmationHash: hashConfirmation(
              organizationId,
              organization.slug,
            ),
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId,
            actorId: userId,
            action: 'organization.deletion_requested',
            details: {
              requestId: request.id,
              scheduledFor: request.scheduledFor.toISOString(),
            },
          },
        });
        return toDeletion(request);
      });
    } catch (error) {
      if (!isUniqueConflict(error)) throw error;
      return this.readActiveDeletion(organizationId, userId);
    }
  }

  async getDeletion(
    organizationId: string,
    userId: string,
  ): Promise<OrganizationDeletionView | null> {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.prepare(tx, organizationId, userId);
      const request = await tx.organizationDeletionRequest.findFirst({
        where: { organizationId },
        orderBy: { createdAt: 'desc' },
      });
      return request ? toDeletion(request) : null;
    });
  }

  async cancelDeletion(
    organizationId: string,
    userId: string,
  ): Promise<OrganizationDeletionView> {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.prepare(tx, organizationId, userId);
      const scheduled = await tx.organizationDeletionRequest.findFirst({
        where: {
          organizationId,
          status: OrganizationDeletionStatus.SCHEDULED,
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!scheduled) {
        return this.rejectInactiveCancellation(tx, organizationId);
      }

      const cancelledAt = new Date();
      const updated = await tx.organizationDeletionRequest.updateMany({
        where: {
          id: scheduled.id,
          organizationId,
          status: OrganizationDeletionStatus.SCHEDULED,
        },
        data: {
          status: OrganizationDeletionStatus.CANCELLED,
          cancelledAt,
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException(
          'This deletion request can no longer be cancelled',
        );
      }
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: userId,
          action: 'organization.deletion_cancelled',
          details: {
            requestId: scheduled.id,
            cancelledAt: cancelledAt.toISOString(),
          },
        },
      });
      return {
        id: scheduled.id,
        status: OrganizationDeletionStatus.CANCELLED,
        scheduledFor: scheduled.scheduledFor,
        cancelledAt,
        createdAt: scheduled.createdAt,
      };
    });
  }

  private async prepare(
    tx: Prisma.TransactionClient,
    organizationId: string,
    userId: string,
  ) {
    await assertActiveAdmin(tx, organizationId, userId);
    const locked = await lockOrganization(tx, organizationId);
    if (!locked) throw new NotFoundException('Organization not found');
  }

  private async assertCurrentPassword(userId: string, currentPassword: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    if (
      !user?.passwordHash ||
      !(await verifyPassword(currentPassword, user.passwordHash))
    ) {
      throw new UnauthorizedException('Current password is incorrect');
    }
  }

  private findActiveExport(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ) {
    return tx.organizationExportJob.findFirst({
      where: {
        organizationId,
        status: { in: ACTIVE_EXPORT_STATUSES },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private findActiveDeletion(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ) {
    return tx.organizationDeletionRequest.findFirst({
      where: {
        organizationId,
        status: { in: ACTIVE_DELETION_STATUSES },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async readActiveExport(organizationId: string, userId: string) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.prepare(tx, organizationId, userId);
      const existing = await this.findActiveExport(tx, organizationId);
      if (!existing) {
        throw new ConflictException('Export request could not be saved');
      }
      return toExport(existing);
    });
  }

  private async readActiveDeletion(organizationId: string, userId: string) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await this.prepare(tx, organizationId, userId);
      const existing = await this.findActiveDeletion(tx, organizationId);
      if (!existing) {
        throw new ConflictException('Deletion request could not be saved');
      }
      return toDeletion(existing);
    });
  }

  private async rejectInactiveCancellation(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ): Promise<never> {
    const latest = await tx.organizationDeletionRequest.findFirst({
      where: { organizationId },
      orderBy: { createdAt: 'desc' },
      select: { status: true },
    });
    if (!latest) throw new NotFoundException('No deletion request found');
    if (latest.status === OrganizationDeletionStatus.CANCELLED) {
      throw new ConflictException('This deletion request is already cancelled');
    }
    throw new ConflictException(
      'This deletion request can no longer be cancelled',
    );
  }
}

function toExport(job: ExportRow): OrganizationExportView {
  return {
    id: job.id,
    status: job.status,
    createdAt: job.createdAt,
    completedAt: job.completedAt,
    expiresAt: job.expiresAt,
    byteSize: job.byteSize === null ? null : job.byteSize.toString(),
  };
}

function toDeletion(request: DeletionRow): OrganizationDeletionView {
  return {
    id: request.id,
    status: request.status,
    scheduledFor: request.scheduledFor,
    cancelledAt: request.cancelledAt,
    createdAt: request.createdAt,
  };
}

function hashConfirmation(organizationId: string, slug: string) {
  return createHash('sha256').update(`${organizationId}:${slug}`).digest('hex');
}

function isUniqueConflict(error: unknown) {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2002'
  );
}

async function assertActiveAdmin(
  tx: Prisma.TransactionClient,
  organizationId: string,
  userId: string,
) {
  const membership = await tx.membership.findFirst({
    where: {
      organizationId,
      userId,
      suspended: false,
      role: MembershipRole.ADMIN,
    },
    select: { id: true },
  });
  if (!membership) {
    throw new ForbiddenException(
      'You do not have permission to perform this action',
    );
  }
}

async function lockOrganization(
  tx: Prisma.TransactionClient,
  organizationId: string,
) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE
  `;
  return rows.length > 0;
}
