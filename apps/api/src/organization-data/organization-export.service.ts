import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import {
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MembershipRole,
  OrganizationExportJobStatus,
  Prisma,
} from '@contexual/database';
import { PrismaService } from '../database/prisma.service';
import { StorageService } from '../files/storage.service';
import {
  ExportFailure,
  assertExportObjectKey,
  exportDownloadHeaders,
  exportObjectKey,
} from './export-key';
import { OrganizationArchiveWriter } from './organization-archive.writer';

const STALE_LOCK_MS = 10 * 60_000;
const HEARTBEAT_MS = 60_000;
const READY_TTL_MS = 24 * 60 * 60 * 1000;
const FAILED_COOLDOWN_MS = 24 * 60 * 60 * 1000;

type ClaimedExport = {
  id: string;
  organizationId: string;
  attempts: number;
  maxAttempts: number;
};

@Injectable()
export class OrganizationExportService {
  private readonly logger = new Logger(OrganizationExportService.name);
  private readonly workerId = `export-${process.pid}-${randomUUID()}`;
  private readonly readyTtlMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly archives: OrganizationArchiveWriter,
    config: ConfigService,
  ) {
    this.readyTtlMs = positive(
      config.get<string>('EXPORT_READY_TTL_MS'),
      READY_TTL_MS,
    );
  }

  async processNext(): Promise<boolean> {
    await this.recoverStaleLocks();
    const job = await this.claimNext();
    if (job) {
      await this.runClaimed(job);
      return true;
    }
    return this.expireNext();
  }

  async openDownload(organizationId: string, userId: string, jobId: string) {
    const ready = await this.loadReadyExport(organizationId, userId, jobId);
    if (!(await this.storage.exists(ready.storageKey))) {
      throw new NotFoundException('Export archive is no longer available');
    }
    await this.prisma.withTenant(organizationId, async (tx) => {
      await assertActiveAdmin(tx, organizationId, userId);
      const current = await tx.organizationExportJob.findFirst({
        where: {
          id: jobId,
          organizationId,
          status: OrganizationExportJobStatus.READY,
          expiresAt: { gt: new Date() },
        },
        select: { id: true },
      });
      if (!current) throw new GoneException('This export has expired');
      await tx.auditLog.create({
        data: {
          organizationId,
          actorId: userId,
          action: 'organization.export_downloaded',
          details: { jobId },
        },
      });
    });
    try {
      const stream = await this.storage.openRead(ready.storageKey);
      return {
        stream,
        headers: exportDownloadHeaders(ready.byteSize),
      };
    } catch {
      throw new NotFoundException('Export archive is no longer available');
    }
  }

  private async runClaimed(job: ClaimedExport) {
    const timer = setInterval(() => {
      void this.touchLock(job);
    }, HEARTBEAT_MS);
    timer.unref();
    try {
      const byteSize = await this.archives.write(job);
      await this.markReady(job, byteSize);
    } catch (error) {
      this.logFailure(job, error);
      if (!(await this.stillOwned(job))) return;
      await this.discard(job).catch(() => undefined);
      await this.failJob(job, error);
    } finally {
      clearInterval(timer);
    }
  }

  private async recoverStaleLocks() {
    const staleBefore = new Date(Date.now() - STALE_LOCK_MS);
    const stale = await this.prisma.organizationExportJob.findMany({
      where: {
        status: OrganizationExportJobStatus.PROCESSING,
        lockedAt: { lt: staleBefore },
      },
      select: { id: true, organizationId: true },
      take: 10,
    });
    for (const job of stale) {
      await this.prisma.withTenant(job.organizationId, (tx) =>
        tx.organizationExportJob.updateMany({
          where: {
            id: job.id,
            organizationId: job.organizationId,
            status: OrganizationExportJobStatus.PROCESSING,
            lockedAt: { lt: staleBefore },
          },
          data: {
            status: OrganizationExportJobStatus.PENDING,
            lockedAt: null,
            lockedBy: null,
            lastError: 'stale_lock_recovered',
            runAfter: new Date(),
          },
        }),
      );
    }
  }

  private async claimNext(): Promise<ClaimedExport | null> {
    const due = await this.prisma.organizationExportJob.findMany({
      where: {
        status: OrganizationExportJobStatus.PENDING,
        runAfter: { lte: new Date() },
        lockedAt: null,
      },
      orderBy: [{ runAfter: 'asc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        organizationId: true,
        attempts: true,
        maxAttempts: true,
      },
      take: 10,
    });
    for (const candidate of due) {
      const claimed = await this.prisma.withTenant(
        candidate.organizationId,
        async (tx) => {
          const updated = await tx.organizationExportJob.updateMany({
            where: {
              id: candidate.id,
              organizationId: candidate.organizationId,
              status: OrganizationExportJobStatus.PENDING,
              lockedAt: null,
            },
            data: {
              status: OrganizationExportJobStatus.PROCESSING,
              attempts: { increment: 1 },
              lockedAt: new Date(),
              lockedBy: this.workerId,
              lastError: null,
            },
          });
          if (updated.count !== 1) return null;
          await tx.auditLog.create({
            data: {
              organizationId: candidate.organizationId,
              actorId: null,
              action: 'organization.export_started',
              details: { jobId: candidate.id },
            },
          });
          return {
            id: candidate.id,
            organizationId: candidate.organizationId,
            attempts: candidate.attempts + 1,
            maxAttempts: candidate.maxAttempts,
          };
        },
      );
      if (claimed) return claimed;
    }
    return null;
  }

  private async markReady(job: ClaimedExport, byteSize: number) {
    const key = exportObjectKey(job.organizationId, job.id);
    const completedAt = new Date();
    const expiresAt = new Date(completedAt.getTime() + this.readyTtlMs);
    await this.prisma.withTenant(job.organizationId, async (tx) => {
      const updated = await tx.organizationExportJob.updateMany({
        where: {
          id: job.id,
          organizationId: job.organizationId,
          status: OrganizationExportJobStatus.PROCESSING,
          lockedBy: this.workerId,
        },
        data: {
          status: OrganizationExportJobStatus.READY,
          storageKey: key,
          byteSize: BigInt(byteSize),
          completedAt,
          expiresAt,
          runAfter: expiresAt,
          lockedAt: null,
          lockedBy: null,
          lastError: null,
        },
      });
      if (updated.count !== 1) {
        throw new ExportFailure('export_failed');
      }
      await tx.auditLog.create({
        data: {
          organizationId: job.organizationId,
          actorId: null,
          action: 'organization.export_completed',
          details: {
            jobId: job.id,
            byteSize: String(byteSize),
            expiresAt: expiresAt.toISOString(),
          },
        },
      });
    });
  }

  private async failJob(job: ClaimedExport, error: unknown) {
    const retry = job.attempts < job.maxAttempts;
    const reason =
      error instanceof ExportFailure ? error.code : 'export_failed';
    await this.prisma.withTenant(job.organizationId, async (tx) => {
      const updated = await tx.organizationExportJob.updateMany({
        where: {
          id: job.id,
          organizationId: job.organizationId,
          status: OrganizationExportJobStatus.PROCESSING,
          lockedBy: this.workerId,
        },
        data: {
          status: retry
            ? OrganizationExportJobStatus.PENDING
            : OrganizationExportJobStatus.FAILED,
          runAfter: new Date(
            Date.now() + (retry ? backoffMs(job.attempts) : FAILED_COOLDOWN_MS),
          ),
          lockedAt: null,
          lockedBy: null,
          lastError: reason,
        },
      });
      if (updated.count !== 1) return;
      await tx.auditLog.create({
        data: {
          organizationId: job.organizationId,
          actorId: null,
          action: 'organization.export_failed',
          details: { jobId: job.id, reason },
        },
      });
    });
  }

  private async expireNext(): Promise<boolean> {
    const due = await this.prisma.organizationExportJob.findFirst({
      where: {
        status: OrganizationExportJobStatus.READY,
        expiresAt: { lte: new Date() },
        runAfter: { lte: new Date() },
      },
      orderBy: { expiresAt: 'asc' },
      select: {
        id: true,
        organizationId: true,
        storageKey: true,
      },
    });
    if (!due) return false;
    let key: string | null = null;
    try {
      if (due.storageKey) {
        assertExportObjectKey(due.storageKey, due.organizationId, due.id);
        key = due.storageKey;
      }
    } catch (error) {
      this.logFailure(
        {
          id: due.id,
          organizationId: due.organizationId,
          attempts: 0,
          maxAttempts: 0,
        },
        error,
      );
      await this.deferExpiry(due.organizationId, due.id);
      return true;
    }
    try {
      if (key) await this.storage.remove(key);
    } catch (error) {
      this.logFailure(
        {
          id: due.id,
          organizationId: due.organizationId,
          attempts: 0,
          maxAttempts: 0,
        },
        error,
      );
      await this.deferExpiry(due.organizationId, due.id);
      return true;
    }
    await this.prisma.withTenant(due.organizationId, async (tx) => {
      const updated = await tx.organizationExportJob.updateMany({
        where: {
          id: due.id,
          organizationId: due.organizationId,
          status: OrganizationExportJobStatus.READY,
        },
        data: {
          status: OrganizationExportJobStatus.EXPIRED,
          storageKey: null,
          lockedAt: null,
          lockedBy: null,
          lastError: null,
        },
      });
      if (updated.count !== 1) return;
      await tx.auditLog.create({
        data: {
          organizationId: due.organizationId,
          actorId: null,
          action: 'organization.export_expired',
          details: { jobId: due.id },
        },
      });
    });
    return true;
  }

  private async loadReadyExport(
    organizationId: string,
    userId: string,
    jobId: string,
  ) {
    return this.prisma.withTenant(organizationId, async (tx) => {
      await assertActiveAdmin(tx, organizationId, userId);
      const job = await tx.organizationExportJob.findFirst({
        where: { id: jobId, organizationId },
        select: {
          id: true,
          status: true,
          expiresAt: true,
          storageKey: true,
          byteSize: true,
        },
      });
      if (!job) throw new NotFoundException('Export not found');
      if (job.status !== OrganizationExportJobStatus.READY) {
        throw new ConflictException('Export is not ready');
      }
      if (!job.expiresAt || job.expiresAt.getTime() <= Date.now()) {
        throw new GoneException('This export has expired');
      }
      if (!job.storageKey) {
        throw new NotFoundException('Export archive is no longer available');
      }
      try {
        assertExportObjectKey(job.storageKey, organizationId, job.id);
      } catch {
        throw new NotFoundException('Export archive is no longer available');
      }
      return {
        storageKey: job.storageKey,
        byteSize: job.byteSize,
      };
    });
  }

  private async discard(job: ClaimedExport) {
    await this.storage.remove(exportObjectKey(job.organizationId, job.id));
  }

  private async touchLock(job: ClaimedExport) {
    await this.prisma.withTenant(job.organizationId, (tx) =>
      tx.organizationExportJob.updateMany({
        where: {
          id: job.id,
          organizationId: job.organizationId,
          status: OrganizationExportJobStatus.PROCESSING,
          lockedBy: this.workerId,
        },
        data: { lockedAt: new Date() },
      }),
    );
  }

  private async stillOwned(job: ClaimedExport) {
    return this.prisma.withTenant(job.organizationId, async (tx) => {
      const current = await tx.organizationExportJob.findFirst({
        where: {
          id: job.id,
          organizationId: job.organizationId,
          status: OrganizationExportJobStatus.PROCESSING,
          lockedBy: this.workerId,
        },
        select: { id: true },
      });
      return current !== null;
    });
  }

  private async deferExpiry(organizationId: string, jobId: string) {
    await this.prisma.withTenant(organizationId, (tx) =>
      tx.organizationExportJob.updateMany({
        where: {
          id: jobId,
          organizationId,
          status: OrganizationExportJobStatus.READY,
        },
        data: {
          lastError: 'storage_cleanup_failed',
          runAfter: new Date(Date.now() + backoffMs(1)),
        },
      }),
    );
  }

  private logFailure(job: ClaimedExport, error: unknown) {
    const reason =
      error instanceof ExportFailure ? error.code : 'export_failed';
    this.logger.error(
      `Export failed organizationId=${job.organizationId} jobId=${job.id} reason=${reason} error=${error instanceof Error ? error.name : 'Error'}`,
    );
  }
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

function backoffMs(attempt: number) {
  return Math.min(60 * 60_000, 5_000 * 2 ** Math.max(0, attempt - 1));
}

function positive(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export type ExportDownload = {
  stream: Readable;
  headers: Record<string, string>;
};
