import { promises as fs } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  ConflictException,
  ForbiddenException,
  GoneException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  MembershipRole,
  OrganizationExportJobStatus,
} from '@contexual/database';
import { StorageService } from '../files/storage.service';
import { ExportFailure, exportObjectKey } from './export-key';
import { OrganizationExportService } from './organization-export.service';

describe('organization export worker', () => {
  it('lets one worker claim a job and leaves a failed organization retryable', async () => {
    const harness = await createHarness();
    harness.addJob('job-a', 'org-a', { maxAttempts: 1 });
    harness.addJob('job-b', 'org-b');
    harness.failOrganizations.add('org-a');

    await harness.service.processNext();
    const failed = harness.job('job-a');
    expect(failed.status).toBe(OrganizationExportJobStatus.FAILED);
    expect(failed.attempts).toBe(1);
    expect(failed.runAfter.getTime()).toBeGreaterThan(Date.now());
    await expect(
      harness.storage.exists(exportObjectKey('org-a', 'job-a')),
    ).resolves.toBe(false);
    expect(
      harness.audits.some(
        (audit) => audit.action === 'organization.export_failed',
      ),
    ).toBe(true);

    await harness.service.processNext();
    expect(harness.job('job-b').status).toBe(OrganizationExportJobStatus.READY);
    expect(harness.job('job-b').byteSize).toBe(BigInt(6));
    expect(harness.job('job-b').expiresAt?.getTime()).toBeGreaterThan(
      Date.now() + 23 * 60 * 60 * 1000,
    );
    expect(harness.job('job-a').status).toBe(
      OrganizationExportJobStatus.FAILED,
    );
    await harness.cleanup();
  });

  it('recovers a stale lock and does not let two workers claim it', async () => {
    const harness = await createHarness();
    harness.addJob('job-a', 'org-a', {
      status: OrganizationExportJobStatus.PROCESSING,
      lockedAt: new Date(Date.now() - 11 * 60 * 1000),
      lockedBy: 'dead-worker',
      attempts: 2,
    });
    const first = harness.service.processNext();
    const second = harness.other.processNext();
    await Promise.all([first, second]);
    expect(harness.writes).toBe(1);
    expect(harness.job('job-a').status).toBe(OrganizationExportJobStatus.READY);
    expect(harness.job('job-a').attempts).toBe(3);
    await harness.cleanup();
  });

  it('deletes an uploaded archive when completion cannot be recorded', async () => {
    const harness = await createHarness();
    harness.addJob('job-a', 'org-a');
    harness.failCompletedAudit = true;
    await harness.service.processNext();
    expect(harness.job('job-a').status).not.toBe(
      OrganizationExportJobStatus.READY,
    );
    await expect(
      harness.storage.exists(exportObjectKey('org-a', 'job-a')),
    ).resolves.toBe(false);
    expect(
      harness.audits.some(
        (audit) => audit.action === 'organization.export_completed',
      ),
    ).toBe(false);
    await harness.cleanup();
  });

  it('expires archives idempotently and keeps a failed cleanup retryable', async () => {
    const harness = await createHarness();
    harness.addJob('job-a', 'org-a');
    await harness.service.processNext();
    const key = exportObjectKey('org-a', 'job-a');
    harness.job('job-a').expiresAt = new Date(Date.now() - 1000);
    harness.job('job-a').runAfter = new Date(Date.now() - 1000);
    jest
      .spyOn(harness.storage, 'remove')
      .mockRejectedValueOnce(new Error('disk'));
    await harness.service.processNext();
    expect(harness.job('job-a').status).toBe(OrganizationExportJobStatus.READY);
    expect(harness.job('job-a').lastError).toBe('storage_cleanup_failed');
    expect(harness.job('job-a').storageKey).toBe(key);

    harness.job('job-a').runAfter = new Date(Date.now() - 1000);
    await harness.storage.remove(key);
    await harness.service.processNext();
    expect(harness.job('job-a').status).toBe(
      OrganizationExportJobStatus.EXPIRED,
    );
    expect(harness.job('job-a').storageKey).toBeNull();
    expect(
      harness.audits.some(
        (audit) => audit.action === 'organization.export_expired',
      ),
    ).toBe(true);

    harness.addJob('job-b', 'org-b');
    await harness.service.processNext();
    await harness.storage.remove(exportObjectKey('org-b', 'job-b'));
    harness.job('job-b').expiresAt = new Date(Date.now() - 1000);
    harness.job('job-b').runAfter = new Date(Date.now() - 1000);
    await harness.service.processNext();
    expect(harness.job('job-b').status).toBe(
      OrganizationExportJobStatus.EXPIRED,
    );
    await harness.cleanup();
  });

  it('downloads only a current archive for an active admin of that organization', async () => {
    const harness = await createHarness();
    harness.addJob('job-a', 'org-a');
    harness.addJob('job-b', 'org-b', {
      status: OrganizationExportJobStatus.PENDING,
    });
    await harness.service.processNext();
    const download = await harness.service.openDownload(
      'org-a',
      'admin-a',
      'job-a',
    );
    download.stream.destroy();
    expect(download.headers['Content-Disposition']).toBe(
      'attachment; filename="organization-export.zip"',
    );
    expect(JSON.stringify(download.headers)).not.toContain('exports/');
    expect(
      harness.audits.some(
        (audit) => audit.action === 'organization.export_downloaded',
      ),
    ).toBe(true);

    await expect(
      harness.service.openDownload('org-a', 'member-a', 'job-a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      harness.service.openDownload('org-a', 'admin-a', 'job-b'),
    ).rejects.toBeInstanceOf(NotFoundException);
    harness.memberships.find((item) => item.userId === 'admin-a')!.suspended =
      true;
    await expect(
      harness.service.openDownload('org-a', 'admin-a', 'job-a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    harness.memberships.find((item) => item.userId === 'admin-a')!.suspended =
      false;

    harness.job('job-b').status = OrganizationExportJobStatus.PENDING;
    await expect(
      harness.service.openDownload('org-b', 'admin-b', 'job-b'),
    ).rejects.toBeInstanceOf(ConflictException);
    harness.job('job-a').expiresAt = new Date(Date.now() - 1000);
    await expect(
      harness.service.openDownload('org-a', 'admin-a', 'job-a'),
    ).rejects.toBeInstanceOf(GoneException);
    await harness.cleanup();
  });
});

type Job = {
  id: string;
  organizationId: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  runAfter: Date;
  lockedAt: Date | null;
  lockedBy: string | null;
  lastError: string | null;
  storageKey: string | null;
  byteSize: bigint | null;
  expiresAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
};

interface FakePrisma {
  organizationExportJob: {
    findMany: (args: {
      where?: unknown;
      orderBy?: unknown;
      take?: number;
    }) => Promise<Job[]>;
    findFirst: (args: {
      where?: unknown;
      orderBy?: unknown;
    }) => Promise<Job | null>;
    updateMany: (args: {
      where: unknown;
      data: Record<string, unknown>;
    }) => Promise<{ count: number }>;
  };
  withTenant: <T>(
    organizationId: string,
    operation: (tx: FakePrisma) => Promise<T>,
  ) => Promise<T>;
  auditLog: {
    create: (args: {
      data: {
        organizationId: string;
        actorId: string | null;
        action: string;
        details: Record<string, string>;
      };
    }) => Promise<unknown>;
  };
  membership: {
    findFirst: (args: {
      where: {
        organizationId: string;
        userId: string;
        role: MembershipRole;
        suspended: boolean;
      };
    }) => Promise<unknown>;
  };
}

async function createHarness() {
  const dir = await fs.mkdtemp(join(tmpdir(), 'contexual-export-worker-'));
  const storage = new StorageService({
    get: (key: string) => (key === 'LOCAL_UPLOAD_DIR' ? dir : undefined),
  } as ConfigService);
  const state = {
    jobs: [] as Job[],
    audits: [] as Array<{
      organizationId: string;
      actorId: string | null;
      action: string;
      details: Record<string, string>;
    }>,
    memberships: [
      {
        organizationId: 'org-a',
        userId: 'admin-a',
        role: MembershipRole.ADMIN,
        suspended: false,
      },
      {
        organizationId: 'org-a',
        userId: 'member-a',
        role: MembershipRole.MEMBER,
        suspended: false,
      },
      {
        organizationId: 'org-b',
        userId: 'admin-b',
        role: MembershipRole.ADMIN,
        suspended: false,
      },
    ],
    failCompletedAudit: false,
    failOrganizations: new Set<string>(),
    writes: 0,
  };

  const prisma: FakePrisma = {
    organizationExportJob: {
      findMany: (args: { where?: unknown; orderBy?: unknown; take?: number }) =>
        Promise.resolve(filterJobs(state.jobs, args).slice(0, args.take ?? 10)),
      findFirst: (args: { where?: unknown; orderBy?: unknown }) =>
        Promise.resolve(filterJobs(state.jobs, args)[0] ?? null),
      updateMany: async (args: {
        where: unknown;
        data: Record<string, unknown>;
      }) => {
        await Promise.resolve();
        const matches = state.jobs.filter((job) =>
          matchesWhere(job, args.where),
        );
        for (const job of matches) applyJob(job, args.data);
        return { count: matches.length };
      },
    },
    withTenant: <T>(
      _organizationId: string,
      operation: (tx: FakePrisma) => Promise<T>,
    ) =>
      runExclusive(async () => {
        const savedJobs = structuredClone(state.jobs);
        const savedAudits = structuredClone(state.audits);
        try {
          return await operation(prisma);
        } catch (error) {
          state.jobs.splice(0, state.jobs.length, ...savedJobs);
          state.audits.splice(0, state.audits.length, ...savedAudits);
          throw error;
        }
      }),
    auditLog: {
      create: (args: {
        data: {
          organizationId: string;
          actorId: string | null;
          action: string;
          details: Record<string, string>;
        };
      }) => {
        if (
          state.failCompletedAudit &&
          args.data.action === 'organization.export_completed'
        ) {
          state.failCompletedAudit = false;
          throw new Error('audit failed');
        }
        state.audits.push(args.data);
        return Promise.resolve(args.data);
      },
    },
    membership: {
      findFirst: (args: {
        where: {
          organizationId: string;
          userId: string;
          role: MembershipRole;
          suspended: boolean;
        };
      }) =>
        Promise.resolve(
          state.memberships.find(
            (membership) =>
              membership.organizationId === args.where.organizationId &&
              membership.userId === args.where.userId &&
              membership.role === args.where.role &&
              membership.suspended === args.where.suspended,
          ) ?? null,
        ),
    },
  };

  const archives = {
    write: async (job: { id: string; organizationId: string }) => {
      state.writes += 1;
      const key = exportObjectKey(job.organizationId, job.id);
      const body = Buffer.from('zip-ok');
      await storage.put(key, body, 'application/zip');
      if (state.failOrganizations.has(job.organizationId)) {
        throw new ExportFailure('source_file_missing');
      }
      return body.length;
    },
  };
  const config = { get: () => undefined } as unknown as ConfigService;
  const service = new OrganizationExportService(
    prisma as never,
    storage,
    archives as never,
    config,
  );
  const other = new OrganizationExportService(
    prisma as never,
    storage,
    archives as never,
    config,
  );
  return {
    service,
    other,
    storage,
    audits: state.audits,
    memberships: state.memberships,
    failOrganizations: state.failOrganizations,
    get writes() {
      return state.writes;
    },
    get failCompletedAudit() {
      return state.failCompletedAudit;
    },
    set failCompletedAudit(value: boolean) {
      state.failCompletedAudit = value;
    },
    addJob(id: string, organizationId: string, overrides: Partial<Job> = {}) {
      state.jobs.push({
        id,
        organizationId,
        status: OrganizationExportJobStatus.PENDING,
        attempts: 0,
        maxAttempts: 5,
        runAfter: new Date(),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
        storageKey: null,
        byteSize: null,
        expiresAt: null,
        completedAt: null,
        createdAt: new Date(state.jobs.length),
        ...overrides,
      });
    },
    job(id: string) {
      const job = state.jobs.find((item) => item.id === id);
      if (!job) throw new Error(`missing ${id}`);
      return job;
    },
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

let queue: Promise<unknown> = Promise.resolve();

function runExclusive<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work);
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function filterJobs(jobs: Job[], args: { where?: unknown; orderBy?: unknown }) {
  const matches = jobs.filter((job) => matchesWhere(job, args.where));
  const order = args.orderBy;
  if (Array.isArray(order)) {
    matches.sort(
      (left, right) =>
        left.runAfter.getTime() - right.runAfter.getTime() ||
        left.createdAt.getTime() - right.createdAt.getTime(),
    );
  } else if (
    order &&
    typeof order === 'object' &&
    'expiresAt' in order &&
    (order as { expiresAt?: string }).expiresAt === 'asc'
  ) {
    matches.sort(
      (left, right) =>
        (left.expiresAt?.getTime() ?? 0) - (right.expiresAt?.getTime() ?? 0),
    );
  }
  return matches.map((job) => ({ ...job }));
}

function matchesWhere(job: Job, where: unknown): boolean {
  if (!where || typeof where !== 'object') return true;
  const record = where as Record<string, unknown>;
  if (Array.isArray(record.AND)) {
    return record.AND.every((item) => matchesWhere(job, item));
  }
  if (typeof record.id === 'string' && job.id !== record.id) return false;
  if (
    typeof record.organizationId === 'string' &&
    job.organizationId !== record.organizationId
  ) {
    return false;
  }
  if (typeof record.status === 'string' && job.status !== record.status)
    return false;
  if (typeof record.lockedBy === 'string' && job.lockedBy !== record.lockedBy) {
    return false;
  }
  if (record.lockedAt === null && job.lockedAt !== null) return false;
  const lockedAt = record.lockedAt as { lt?: Date } | undefined;
  if (lockedAt?.lt && !(job.lockedAt && job.lockedAt < lockedAt.lt))
    return false;
  const runAfter = record.runAfter as { lte?: Date } | undefined;
  if (runAfter?.lte && job.runAfter > runAfter.lte) return false;
  const expiresAt = record.expiresAt as { lte?: Date; gt?: Date } | undefined;
  if (expiresAt?.lte && !(job.expiresAt && job.expiresAt <= expiresAt.lte)) {
    return false;
  }
  if (expiresAt?.gt && !(job.expiresAt && job.expiresAt > expiresAt.gt)) {
    return false;
  }
  return true;
}

function applyJob(job: Job, data: Record<string, unknown>) {
  if (typeof data.status === 'string') job.status = data.status;
  const attempts = data.attempts as { increment?: number } | undefined;
  if (attempts?.increment) job.attempts += attempts.increment;
  if ('lockedAt' in data) job.lockedAt = data.lockedAt as Date | null;
  if ('lockedBy' in data) job.lockedBy = data.lockedBy as string | null;
  if ('lastError' in data) job.lastError = data.lastError as string | null;
  if ('storageKey' in data) job.storageKey = data.storageKey as string | null;
  if ('byteSize' in data) job.byteSize = data.byteSize as bigint | null;
  if ('completedAt' in data) job.completedAt = data.completedAt as Date | null;
  if ('expiresAt' in data) job.expiresAt = data.expiresAt as Date | null;
  if (data.runAfter instanceof Date) job.runAfter = data.runAfter;
}
