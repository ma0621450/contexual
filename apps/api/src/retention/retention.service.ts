import { randomUUID } from 'crypto';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  DataRetentionJobStatus,
  DataRetentionTargetType,
  Prisma,
} from '@contexual/database';
import { PrismaService } from '../database/prisma.service';
import { StorageService } from '../files/storage.service';
import {
  assertRetentionDays,
  retentionBackoffMs,
  retentionCutoff,
  type RetentionDays,
} from './retention.policy';

const SAMPLE_LIMIT = 10;
const ENQUEUE_BATCH = 25;
const STALE_LOCK_MS = 10 * 60_000;
/** A failed target waits a day before it may be attempted again. */
const FAILED_COOLDOWN_MS = 24 * 60 * 60 * 1000;

type ClaimedJob = {
  id: string;
  organizationId: string;
  targetType: DataRetentionTargetType;
  targetId: string;
  storageKey: string | null;
  attempts: number;
  maxAttempts: number;
  deletionAuthorizedAt: Date | null;
};

@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);
  private readonly workerId = `retention-${process.pid}-${randomUUID()}`;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async getSettings(organizationId: string) {
    const organization = await this.requireOrganization(organizationId);
    return {
      conversationRetentionDays: organization.conversationRetentionDays,
      fileRetentionDays: organization.fileRetentionDays,
    };
  }

  async updateSettings(
    organizationId: string,
    actorId: string,
    conversationRetentionDays: number | null,
    fileRetentionDays: number | null,
  ) {
    assertRetentionDays(conversationRetentionDays, 'Conversation retention');
    assertRetentionDays(fileRetentionDays, 'File retention');

    return this.prisma.withTenant(organizationId, async (tx) => {
      const locked = await lockOrganization(tx, organizationId);
      if (!locked) throw new NotFoundException('Organization not found');
      const current = await tx.organization.findUnique({
        where: { id: organizationId },
        select: {
          conversationRetentionDays: true,
          fileRetentionDays: true,
        },
      });
      if (!current) throw new NotFoundException('Organization not found');
      if (
        current.conversationRetentionDays === conversationRetentionDays &&
        current.fileRetentionDays === fileRetentionDays
      ) {
        return { conversationRetentionDays, fileRetentionDays };
      }

      await tx.organization.update({
        where: { id: organizationId },
        data: { conversationRetentionDays, fileRetentionDays },
      });
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId,
          action: 'organization.retention_policy_updated',
          details: {
            previousConversationRetentionDays:
              current.conversationRetentionDays,
            conversationRetentionDays,
            previousFileRetentionDays: current.fileRetentionDays,
            fileRetentionDays,
          },
        },
      });
      await this.cancelObsoleteJobs(
        tx,
        organizationId,
        DataRetentionTargetType.CONVERSATION,
        current.conversationRetentionDays,
        conversationRetentionDays,
      );
      await this.cancelObsoleteJobs(
        tx,
        organizationId,
        DataRetentionTargetType.FILE,
        current.fileRetentionDays,
        fileRetentionDays,
      );
      return { conversationRetentionDays, fileRetentionDays };
    });
  }

  async preview(
    organizationId: string,
    proposed: {
      conversationRetentionDays?: RetentionDays;
      fileRetentionDays?: RetentionDays;
    } = {},
  ) {
    if (proposed.conversationRetentionDays !== undefined) {
      assertRetentionDays(
        proposed.conversationRetentionDays,
        'Conversation retention',
      );
    }
    if (proposed.fileRetentionDays !== undefined) {
      assertRetentionDays(proposed.fileRetentionDays, 'File retention');
    }

    const saved = await this.getSettings(organizationId);
    const conversationRetentionDays =
      proposed.conversationRetentionDays === undefined
        ? saved.conversationRetentionDays
        : proposed.conversationRetentionDays;
    const fileRetentionDays =
      proposed.fileRetentionDays === undefined
        ? saved.fileRetentionDays
        : proposed.fileRetentionDays;
    const now = new Date();
    const conversationCutoff = retentionCutoff(conversationRetentionDays, now);
    const fileCutoff = retentionCutoff(fileRetentionDays, now);

    return this.prisma.withTenant(organizationId, async (tx) => {
      const conversationWhere = conversationCutoff
        ? {
            organizationId,
            lastActivityAt: { lt: conversationCutoff },
          }
        : null;
      const fileWhere = fileCutoff
        ? { organizationId, createdAt: { lt: fileCutoff } }
        : null;
      const expiredConversationCount = conversationWhere
        ? await tx.conversation.count({ where: conversationWhere })
        : 0;
      const conversations = conversationWhere
        ? await tx.conversation.findMany({
            where: conversationWhere,
            orderBy: { lastActivityAt: 'asc' },
            take: SAMPLE_LIMIT,
            select: {
              id: true,
              title: true,
              lastActivityAt: true,
              isArchived: true,
            },
          })
        : [];
      const expiredFileCount = fileWhere
        ? await tx.storedFile.count({ where: fileWhere })
        : 0;
      const files = fileWhere
        ? await tx.storedFile.findMany({
            where: fileWhere,
            orderBy: { createdAt: 'asc' },
            take: SAMPLE_LIMIT,
            select: { id: true, filename: true, createdAt: true },
          })
        : [];

      return {
        conversationRetentionDays,
        fileRetentionDays,
        conversationCutoff: conversationCutoff?.toISOString() ?? null,
        fileCutoff: fileCutoff?.toISOString() ?? null,
        expiredConversationCount,
        expiredFileCount,
        conversations: conversations.map((conversation) => ({
          id: conversation.id,
          title: conversation.title,
          lastActivityAt: conversation.lastActivityAt.toISOString(),
          isArchived: conversation.isArchived,
        })),
        files: files.map((file) => ({
          id: file.id,
          filename: file.filename,
          createdAt: file.createdAt.toISOString(),
        })),
      };
    });
  }

  async processNext(): Promise<boolean> {
    await this.enqueueDue();
    const organizations = await this.prisma.organization.findMany({
      where: {
        OR: [
          { conversationRetentionDays: { not: null } },
          { fileRetentionDays: { not: null } },
          {
            retentionJobs: {
              some: {
                status: {
                  in: [
                    DataRetentionJobStatus.PENDING,
                    DataRetentionJobStatus.RETRY,
                    DataRetentionJobStatus.PROCESSING,
                    DataRetentionJobStatus.DELETING,
                  ],
                },
              },
            },
          },
        ],
      },
      select: { id: true },
    });

    for (const organization of organizations) {
      const job = await this.claimNext(organization.id);
      if (!job) continue;
      try {
        if (job.targetType === DataRetentionTargetType.CONVERSATION) {
          await this.deleteExpiredConversation(job);
        } else {
          await this.deleteExpiredFile(job);
        }
      } catch (error) {
        this.recordFailure(job, 'Retention deletion failed', error);
        if (job.deletionAuthorizedAt) {
          await this.deferAuthorizedFile(job, 'Retention deletion failed');
        } else {
          await this.failJob(job, 'Retention deletion failed', true);
        }
      }
      return true;
    }
    return false;
  }

  private async enqueueDue(): Promise<void> {
    const organizations = await this.prisma.organization.findMany({
      where: {
        OR: [
          { conversationRetentionDays: { not: null } },
          { fileRetentionDays: { not: null } },
        ],
      },
      select: { id: true },
    });

    for (const organization of organizations) {
      await this.prisma.withTenant(organization.id, async (tx) => {
        const locked = await lockOrganization(tx, organization.id);
        if (!locked) return;
        const current = await tx.organization.findUnique({
          where: { id: organization.id },
          select: {
            conversationRetentionDays: true,
            fileRetentionDays: true,
          },
        });
        if (!current) return;
        await this.requeueCooledDownFailures(tx, organization.id);
        if (current.conversationRetentionDays) {
          await this.enqueueTargets(tx, {
            organizationId: organization.id,
            targetType: DataRetentionTargetType.CONVERSATION,
            cutoff: retentionCutoff(current.conversationRetentionDays)!,
          });
        }
        if (current.fileRetentionDays) {
          await this.enqueueTargets(tx, {
            organizationId: organization.id,
            targetType: DataRetentionTargetType.FILE,
            cutoff: retentionCutoff(current.fileRetentionDays)!,
          });
        }
      });
    }
  }

  private async enqueueTargets(
    tx: Prisma.TransactionClient,
    input: {
      organizationId: string;
      targetType: DataRetentionTargetType;
      cutoff: Date;
    },
  ) {
    const candidates =
      input.targetType === DataRetentionTargetType.CONVERSATION
        ? await tx.conversation.findMany({
            where: {
              organizationId: input.organizationId,
              lastActivityAt: { lt: input.cutoff },
            },
            orderBy: { lastActivityAt: 'asc' },
            take: ENQUEUE_BATCH,
            select: { id: true },
          })
        : await tx.storedFile.findMany({
            where: {
              organizationId: input.organizationId,
              createdAt: { lt: input.cutoff },
            },
            orderBy: { createdAt: 'asc' },
            take: ENQUEUE_BATCH,
            select: { id: true, storageKey: true },
          });

    if (candidates.length === 0) return;
    const existing = await tx.dataRetentionJob.findMany({
      where: {
        organizationId: input.organizationId,
        targetType: input.targetType,
        targetId: { in: candidates.map((candidate) => candidate.id) },
      },
    });
    const existingTargets = new Set(existing.map((job) => job.targetId));
    const toCreate: Prisma.DataRetentionJobCreateManyInput[] = [];

    for (const candidate of candidates) {
      if (existingTargets.has(candidate.id)) continue;
      const storageKey =
        'storageKey' in candidate && typeof candidate.storageKey === 'string'
          ? candidate.storageKey
          : null;
      toCreate.push({
        organizationId: input.organizationId,
        targetType: input.targetType,
        targetId: candidate.id,
        storageKey,
        status: DataRetentionJobStatus.PENDING,
      });
    }

    if (toCreate.length === 0) return;
    await tx.dataRetentionJob.createMany({
      data: toCreate,
      skipDuplicates: true,
    });
  }

  /**
   * A FAILED job stays failed until its cooldown elapses. Attempts are kept,
   * so the next cycle cannot start again on the following poll.
   */
  private async requeueCooledDownFailures(
    tx: Prisma.TransactionClient,
    organizationId: string,
  ) {
    await tx.dataRetentionJob.updateMany({
      where: {
        organizationId,
        status: DataRetentionJobStatus.FAILED,
        deletionAuthorizedAt: null,
        runAfter: { lte: new Date() },
      },
      data: {
        status: DataRetentionJobStatus.PENDING,
        lockedAt: null,
        lockedBy: null,
        lastError: null,
        completedAt: null,
        runAfter: new Date(),
      },
    });
  }

  private async claimNext(organizationId: string): Promise<ClaimedJob | null> {
    const staleBefore = new Date(Date.now() - STALE_LOCK_MS);
    return this.prisma.withTenant(organizationId, async (tx) => {
      await tx.dataRetentionJob.updateMany({
        where: {
          organizationId,
          status: DataRetentionJobStatus.PROCESSING,
          lockedAt: { lt: staleBefore },
        },
        data: {
          status: DataRetentionJobStatus.RETRY,
          runAfter: new Date(),
          lockedAt: null,
          lockedBy: null,
          lastError: 'A stale worker lock was recovered',
        },
      });
      await tx.dataRetentionJob.updateMany({
        where: {
          organizationId,
          status: DataRetentionJobStatus.DELETING,
          lockedAt: { lt: staleBefore },
        },
        data: {
          lockedAt: null,
          lockedBy: null,
          lastError: 'A stale worker lock was recovered',
        },
      });

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const candidate = await tx.dataRetentionJob.findFirst({
          where: {
            organizationId,
            runAfter: { lte: new Date() },
            lockedAt: null,
            OR: [
              {
                status: {
                  in: [
                    DataRetentionJobStatus.PENDING,
                    DataRetentionJobStatus.RETRY,
                  ],
                },
              },
              { status: DataRetentionJobStatus.DELETING },
            ],
          },
          orderBy: [{ runAfter: 'asc' }, { createdAt: 'asc' }],
        });
        if (!candidate) return null;
        const claimed = await tx.dataRetentionJob.updateMany({
          where: {
            id: candidate.id,
            organizationId,
            status: candidate.status,
            lockedAt: null,
          },
          data: {
            status:
              candidate.deletionAuthorizedAt === null
                ? DataRetentionJobStatus.PROCESSING
                : DataRetentionJobStatus.DELETING,
            attempts: { increment: 1 },
            lockedAt: new Date(),
            lockedBy: this.workerId,
          },
        });
        if (claimed.count !== 1) continue;
        return {
          id: candidate.id,
          organizationId,
          targetType: candidate.targetType,
          targetId: candidate.targetId,
          storageKey: candidate.storageKey,
          attempts: candidate.attempts + 1,
          maxAttempts: candidate.maxAttempts,
          deletionAuthorizedAt: candidate.deletionAuthorizedAt,
        };
      }
      return null;
    });
  }

  private async deleteExpiredConversation(job: ClaimedJob) {
    await this.prisma.withTenant(job.organizationId, async (tx) => {
      const locked = await lockOrganization(tx, job.organizationId);
      const currentJob = await tx.dataRetentionJob.findFirst({
        where: {
          id: job.id,
          organizationId: job.organizationId,
          status: DataRetentionJobStatus.PROCESSING,
          deletionAuthorizedAt: null,
        },
      });
      if (!locked || !currentJob) return;
      const eligible = await this.conversationStillEligible(
        tx,
        job.organizationId,
        job.targetId,
      );
      if (!eligible) {
        await this.cancelJob(tx, job);
        return;
      }

      const deleted = await tx.conversation.deleteMany({
        where: { id: job.targetId, organizationId: job.organizationId },
      });
      if (deleted.count > 0) {
        await tx.auditLog.create({
          data: {
            organizationId: job.organizationId,
            actorId: null,
            action: 'conversation.retention_deleted',
            details: {
              conversationId: job.targetId,
              deletedAt: new Date().toISOString(),
              count: deleted.count,
            },
          },
        });
      }
      await this.markCompleted(tx, job);
    });
  }

  /**
   * Object storage cannot join the database transaction. Committing
   * deletionAuthorizedAt is the point of no return: later policy changes do
   * not cancel the job, and a crash retries the same storage key.
   */
  private async deleteExpiredFile(job: ClaimedJob) {
    const authorized = job.deletionAuthorizedAt
      ? job
      : await this.authorizeFileDeletion(job);
    if (!authorized) return;

    try {
      if (authorized.storageKey) {
        await this.storage.remove(authorized.storageKey);
      }
    } catch (error) {
      this.recordFailure(authorized, 'Storage deletion failed', error);
      await this.deferAuthorizedFile(authorized, 'Storage deletion failed');
      return;
    }

    try {
      await this.finalizeFileDeletion(authorized);
    } catch (error) {
      this.recordFailure(authorized, 'Retention deletion failed', error);
      await this.deferAuthorizedFile(authorized, 'Retention deletion failed');
    }
  }

  private async authorizeFileDeletion(
    job: ClaimedJob,
  ): Promise<ClaimedJob | null> {
    return this.prisma.withTenant(job.organizationId, async (tx) => {
      const locked = await lockOrganization(tx, job.organizationId);
      const currentJob = await tx.dataRetentionJob.findFirst({
        where: {
          id: job.id,
          organizationId: job.organizationId,
          deletionAuthorizedAt: null,
          status: DataRetentionJobStatus.PROCESSING,
        },
      });
      if (!locked || !currentJob) return null;
      const file = await this.fileStillEligible(
        tx,
        job.organizationId,
        job.targetId,
      );
      if (!file) {
        await this.cancelJob(tx, job);
        return null;
      }

      const deletionAuthorizedAt = new Date();
      const authorized = await tx.dataRetentionJob.updateMany({
        where: {
          id: job.id,
          organizationId: job.organizationId,
          deletionAuthorizedAt: null,
        },
        data: {
          status: DataRetentionJobStatus.DELETING,
          storageKey: file.storageKey,
          deletionAuthorizedAt,
          lockedAt: new Date(),
          lockedBy: this.workerId,
        },
      });
      if (authorized.count !== 1) return null;
      return {
        ...job,
        storageKey: file.storageKey,
        deletionAuthorizedAt,
      };
    });
  }

  private async finalizeFileDeletion(job: ClaimedJob) {
    await this.prisma.withTenant(job.organizationId, async (tx) => {
      const current = await tx.storedFile.findFirst({
        where: { id: job.targetId, organizationId: job.organizationId },
        select: { id: true, storageKey: true, sizeBytes: true },
      });
      if (!current) {
        await this.markCompleted(tx, job);
        return;
      }
      if (current.storageKey !== job.storageKey) {
        await tx.dataRetentionJob.updateMany({
          where: { id: job.id, organizationId: job.organizationId },
          data: {
            storageKey: current.storageKey,
            status: DataRetentionJobStatus.DELETING,
            runAfter: new Date(),
            lockedAt: null,
            lockedBy: null,
            lastError: 'The file storage key changed before deletion',
          },
        });
        return;
      }

      const deleted = await tx.storedFile.deleteMany({
        where: { id: current.id, organizationId: job.organizationId },
      });
      if (deleted.count > 0) {
        await tx.organization.update({
          where: { id: job.organizationId },
          data: {
            storageBytesUsed: { decrement: BigInt(current.sizeBytes) },
            storedFileCount: { decrement: 1 },
          },
        });
        await tx.auditLog.create({
          data: {
            organizationId: job.organizationId,
            actorId: null,
            action: 'file.retention_deleted',
            details: {
              fileId: current.id,
              deletedAt: new Date().toISOString(),
              count: deleted.count,
            },
          },
        });
      }
      await this.markCompleted(tx, job);
    });
  }

  private async conversationStillEligible(
    tx: Prisma.TransactionClient,
    organizationId: string,
    conversationId: string,
  ) {
    const organization = await tx.organization.findUnique({
      where: { id: organizationId },
      select: { conversationRetentionDays: true },
    });
    if (!organization?.conversationRetentionDays) return false;
    const conversation = await tx.conversation.findFirst({
      where: { id: conversationId, organizationId },
      select: { lastActivityAt: true },
    });
    if (!conversation) return false;
    const cutoff = retentionCutoff(organization.conversationRetentionDays);
    return cutoff !== null && conversation.lastActivityAt < cutoff;
  }

  private async fileStillEligible(
    tx: Prisma.TransactionClient,
    organizationId: string,
    fileId: string,
  ) {
    const organization = await tx.organization.findUnique({
      where: { id: organizationId },
      select: { fileRetentionDays: true },
    });
    if (!organization?.fileRetentionDays) return null;
    const file = await tx.storedFile.findFirst({
      where: { id: fileId, organizationId },
      select: { storageKey: true, createdAt: true },
    });
    if (!file) return null;
    const cutoff = retentionCutoff(organization.fileRetentionDays);
    if (!cutoff || file.createdAt >= cutoff) return null;
    return file;
  }

  private async cancelObsoleteJobs(
    tx: Prisma.TransactionClient,
    organizationId: string,
    targetType: DataRetentionTargetType,
    previousDays: number | null,
    nextDays: number | null,
  ) {
    if (previousDays === nextDays) return;
    const longer =
      nextDays === null || (previousDays !== null && nextDays > previousDays);
    if (!longer) return;

    const jobs = await tx.dataRetentionJob.findMany({
      where: {
        organizationId,
        targetType,
        deletionAuthorizedAt: null,
      },
      select: { id: true, targetId: true },
    });
    if (jobs.length === 0) return;

    let cancelIds = jobs.map((job) => job.id);
    if (nextDays !== null) {
      const cutoff = retentionCutoff(nextDays)!;
      const targetIds = jobs.map((job) => job.targetId);
      const stillExpired =
        targetType === DataRetentionTargetType.CONVERSATION
          ? await tx.conversation.findMany({
              where: {
                organizationId,
                id: { in: targetIds },
                lastActivityAt: { lt: cutoff },
              },
              select: { id: true },
            })
          : await tx.storedFile.findMany({
              where: {
                organizationId,
                id: { in: targetIds },
                createdAt: { lt: cutoff },
              },
              select: { id: true },
            });
      const keep = new Set(stillExpired.map((row) => row.id));
      cancelIds = jobs
        .filter((job) => !keep.has(job.targetId))
        .map((job) => job.id);
    }
    if (cancelIds.length === 0) return;
    await tx.dataRetentionJob.deleteMany({
      where: {
        organizationId,
        id: { in: cancelIds },
        deletionAuthorizedAt: null,
      },
    });
  }

  private async cancelJob(tx: Prisma.TransactionClient, job: ClaimedJob) {
    await tx.dataRetentionJob.deleteMany({
      where: {
        id: job.id,
        organizationId: job.organizationId,
        deletionAuthorizedAt: null,
      },
    });
  }

  private async markCompleted(tx: Prisma.TransactionClient, job: ClaimedJob) {
    await tx.dataRetentionJob.updateMany({
      where: { id: job.id, organizationId: job.organizationId },
      data: {
        status: DataRetentionJobStatus.COMPLETED,
        completedAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    });
  }

  private async failJob(job: ClaimedJob, message: string, retryable: boolean) {
    const retry = retryable && job.attempts < job.maxAttempts;
    await this.prisma.withTenant(job.organizationId, (tx) =>
      tx.dataRetentionJob.updateMany({
        where: {
          id: job.id,
          organizationId: job.organizationId,
          deletionAuthorizedAt: null,
        },
        data: {
          status: retry
            ? DataRetentionJobStatus.RETRY
            : DataRetentionJobStatus.FAILED,
          runAfter: new Date(
            Date.now() +
              (retry ? retentionBackoffMs(job.attempts) : FAILED_COOLDOWN_MS),
          ),
          lockedAt: null,
          lockedBy: null,
          lastError: message.slice(0, 500),
        },
      }),
    );
  }

  private async deferAuthorizedFile(job: ClaimedJob, message: string) {
    const retry = job.attempts < job.maxAttempts;
    await this.prisma.withTenant(job.organizationId, (tx) =>
      tx.dataRetentionJob.updateMany({
        where: {
          id: job.id,
          organizationId: job.organizationId,
          deletionAuthorizedAt: { not: null },
        },
        data: {
          status: DataRetentionJobStatus.DELETING,
          runAfter: new Date(
            Date.now() +
              (retry ? retentionBackoffMs(job.attempts) : FAILED_COOLDOWN_MS),
          ),
          lockedAt: null,
          lockedBy: null,
          lastError: message.slice(0, 500),
        },
      }),
    );
  }

  private recordFailure(job: ClaimedJob, message: string, error?: unknown) {
    const errorName = error instanceof Error ? error.name : 'none';
    this.logger.error(
      `Retention deletion failed organizationId=${job.organizationId} targetType=${job.targetType} targetId=${job.targetId} jobId=${job.id} reason=${message} error=${errorName}`,
    );
  }

  private async requireOrganization(organizationId: string) {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: {
        conversationRetentionDays: true,
        fileRetentionDays: true,
      },
    });
    if (!organization) throw new NotFoundException('Organization not found');
    return organization;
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
