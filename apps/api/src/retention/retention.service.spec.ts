import { ForbiddenException, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  DataRetentionJobStatus,
  DataRetentionTargetType,
  MembershipRole,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { RetentionService } from './retention.service';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

type Job = {
  id: string;
  organizationId: string;
  targetType: 'CONVERSATION' | 'FILE';
  targetId: string;
  storageKey: string | null;
  status: string;
  attempts: number;
  maxAttempts: number;
  runAfter: Date;
  lockedAt: Date | null;
  lockedBy: string | null;
  lastError: string | null;
  deletionAuthorizedAt: Date | null;
  createdAt: Date;
  completedAt: Date | null;
};

function createHarness(options?: {
  pausePolicyRead?: () => Promise<void>;
  remove?: (key: string) => void;
}) {
  const orgs = [
    {
      id: 'org-1',
      conversationRetentionDays: 30 as number | null,
      fileRetentionDays: 30 as number | null,
      storageBytesUsed: 1000n,
      storedFileCount: 2,
    },
    {
      id: 'org-2',
      conversationRetentionDays: null as number | null,
      fileRetentionDays: null as number | null,
      storageBytesUsed: 0n,
      storedFileCount: 0,
    },
  ];
  const conversations = [
    {
      id: 'old-chat',
      organizationId: 'org-1',
      title: 'Old plan',
      instructions: 'secret instructions',
      shareToken: 'share-secret',
      isArchived: true,
      lastActivityAt: new Date(now - 40 * DAY),
      updatedAt: new Date(now - DAY),
      messages: ['hello secret'],
    },
    {
      id: 'fresh-chat',
      organizationId: 'org-1',
      title: 'Fresh plan',
      instructions: null as string | null,
      shareToken: null as string | null,
      isArchived: false,
      lastActivityAt: new Date(now - DAY),
      updatedAt: new Date(now - 40 * DAY),
      messages: ['still here'],
    },
    {
      id: 'other-org-chat',
      organizationId: 'org-2',
      title: 'Other org',
      instructions: null as string | null,
      shareToken: 'other-secret',
      isArchived: false,
      lastActivityAt: new Date(now - 400 * DAY),
      updatedAt: new Date(now - 400 * DAY),
      messages: ['do not delete'],
    },
  ];
  const files = [
    {
      id: 'shared-file',
      organizationId: 'org-1',
      filename: 'brief.pdf',
      createdAt: new Date(now - 40 * DAY),
      storageKey: 'clean/org-1/shared-file',
      sizeBytes: 400,
      extractedText: 'secret extract',
      embedding: [0.1, 0.2],
    },
    {
      id: 'fresh-file',
      organizationId: 'org-1',
      filename: 'new.txt',
      createdAt: new Date(now - DAY),
      storageKey: 'clean/org-1/fresh-file',
      sizeBytes: 600,
      extractedText: 'new',
      embedding: [0.3],
    },
  ];
  const attachments = [
    { conversationId: 'old-chat', fileId: 'shared-file' },
    { conversationId: 'fresh-chat', fileId: 'shared-file' },
  ];
  const folderLinks = [{ folderId: 'folder-1', fileId: 'shared-file' }];
  const jobs: Job[] = [];
  const audits: Array<Record<string, unknown>> = [];
  let auditShouldThrow = false;
  let jobSequence = 0;
  const removedKeys: string[] = [];
  let storageFailures = 0;

  function snapshot() {
    return {
      orgs: orgs.map((org) => ({ ...org })),
      conversations: conversations.map((conversation) => ({
        ...conversation,
        messages: [...conversation.messages],
      })),
      files: files.map((file) => ({ ...file, embedding: [...file.embedding] })),
      attachments: attachments.map((attachment) => ({ ...attachment })),
      folderLinks: folderLinks.map((link) => ({ ...link })),
      jobs: jobs.map((job) => ({ ...job })),
      audits: audits.map((audit) => ({ ...audit })),
    };
  }

  function restore(saved: ReturnType<typeof snapshot>) {
    orgs.splice(0, orgs.length, ...saved.orgs);
    conversations.splice(0, conversations.length, ...saved.conversations);
    files.splice(0, files.length, ...saved.files);
    attachments.splice(0, attachments.length, ...saved.attachments);
    folderLinks.splice(0, folderLinks.length, ...saved.folderLinks);
    jobs.splice(0, jobs.length, ...saved.jobs);
    audits.splice(0, audits.length, ...saved.audits);
  }

  function matchesJob(job: Job, where: Record<string, unknown>) {
    if (Array.isArray(where.OR)) {
      const { OR, ...rest } = where;
      if (!matchesJob(job, rest)) return false;
      return (OR as Array<Record<string, unknown>>).some((clause) =>
        matchesJob(job, clause),
      );
    }
    if (where.id && !inList(where.id, job.id)) return false;
    if (where.organizationId && job.organizationId !== where.organizationId) {
      return false;
    }
    if (where.targetType && job.targetType !== where.targetType) return false;
    if (where.targetId && !inList(where.targetId, job.targetId)) return false;
    if (where.status && !inList(where.status, job.status)) return false;
    if (
      'lockedAt' in where &&
      where.lockedAt === null &&
      job.lockedAt !== null
    ) {
      return false;
    }
    const lockedAt = where.lockedAt as { lt?: Date } | null | undefined;
    if (
      lockedAt &&
      typeof lockedAt === 'object' &&
      lockedAt.lt &&
      (!job.lockedAt || job.lockedAt >= lockedAt.lt)
    ) {
      return false;
    }
    if ('deletionAuthorizedAt' in where) {
      const authorized = where.deletionAuthorizedAt as { not?: null } | null;
      if (authorized === null && job.deletionAuthorizedAt !== null)
        return false;
      if (authorized && typeof authorized === 'object' && 'not' in authorized) {
        if (job.deletionAuthorizedAt === null) return false;
      }
    }
    const runAfter = where.runAfter as { lte?: Date } | undefined;
    if (runAfter?.lte && job.runAfter > runAfter.lte) return false;
    return true;
  }

  const tx = {
    organization: {
      findUnique: ({ where }: { where: { id: string } }) => {
        const read = () => {
          const organization = orgs.find((org) => org.id === where.id);
          return organization ? { ...organization } : null;
        };
        const pause = options?.pausePolicyRead?.();
        return pause ? pause.then(read) : read();
      },
      findMany: ({
        where,
      }: {
        where?: { OR?: Array<Record<string, unknown>> };
      }) =>
        orgs.filter((org) => {
          if (!where?.OR) return true;
          return where.OR.some((clause) => {
            if ('conversationRetentionDays' in clause) {
              return org.conversationRetentionDays !== null;
            }
            if ('fileRetentionDays' in clause)
              return org.fileRetentionDays !== null;
            if ('retentionJobs' in clause) {
              const statuses = (
                clause.retentionJobs as { some: { status: { in: string[] } } }
              ).some.status.in;
              return jobs.some(
                (job) =>
                  job.organizationId === org.id &&
                  statuses.includes(job.status),
              );
            }
            return false;
          });
        }),
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const org = orgs.find((item) => item.id === where.id);
        if (!org) throw new Error('missing org');
        if ('conversationRetentionDays' in data) {
          org.conversationRetentionDays = data.conversationRetentionDays as
            | number
            | null;
        }
        if ('fileRetentionDays' in data) {
          org.fileRetentionDays = data.fileRetentionDays as number | null;
        }
        const bytes = data.storageBytesUsed as
          | { decrement?: bigint }
          | undefined;
        if (bytes?.decrement !== undefined) {
          org.storageBytesUsed -= bytes.decrement;
        }
        const count = data.storedFileCount as
          | { decrement?: number }
          | undefined;
        if (count?.decrement !== undefined)
          org.storedFileCount -= count.decrement;
        return org;
      },
    },
    conversation: {
      count: ({ where }: { where: Record<string, unknown> }) =>
        conversations.filter((conversation) =>
          matchesConversation(conversation, where),
        ).length,
      findMany: ({ where }: { where: Record<string, unknown> }) =>
        conversations
          .filter((conversation) => matchesConversation(conversation, where))
          .sort(
            (left, right) =>
              left.lastActivityAt.getTime() - right.lastActivityAt.getTime(),
          ),
      findFirst: ({ where }: { where: Record<string, unknown> }) => {
        const conversation = conversations.find((item) =>
          matchesConversation(item, where),
        );
        return conversation
          ? { ...conversation, messages: [...conversation.messages] }
          : null;
      },
      deleteMany: ({
        where,
      }: {
        where: { id: string; organizationId: string };
      }) => {
        const index = conversations.findIndex(
          (conversation) =>
            conversation.id === where.id &&
            conversation.organizationId === where.organizationId,
        );
        if (index < 0) return { count: 0 };
        const removed = conversations.splice(index, 1)[0];
        for (let cursor = attachments.length - 1; cursor >= 0; cursor -= 1) {
          if (attachments[cursor]?.conversationId === removed?.id) {
            attachments.splice(cursor, 1);
          }
        }
        return { count: 1 };
      },
    },
    storedFile: {
      count: ({ where }: { where: Record<string, unknown> }) =>
        files.filter((file) => matchesFile(file, where)).length,
      findMany: ({ where }: { where: Record<string, unknown> }) =>
        files
          .filter((file) => matchesFile(file, where))
          .sort(
            (left, right) =>
              left.createdAt.getTime() - right.createdAt.getTime(),
          ),
      findFirst: ({
        where,
      }: {
        where: { id: string; organizationId: string };
      }) =>
        files.find(
          (file) =>
            file.id === where.id &&
            file.organizationId === where.organizationId,
        ) ?? null,
      deleteMany: ({
        where,
      }: {
        where: { id: string; organizationId: string };
      }) => {
        const index = files.findIndex(
          (file) =>
            file.id === where.id &&
            file.organizationId === where.organizationId,
        );
        if (index < 0) return { count: 0 };
        files.splice(index, 1);
        for (let cursor = attachments.length - 1; cursor >= 0; cursor -= 1) {
          if (attachments[cursor]?.fileId === where.id)
            attachments.splice(cursor, 1);
        }
        for (let cursor = folderLinks.length - 1; cursor >= 0; cursor -= 1) {
          if (folderLinks[cursor]?.fileId === where.id)
            folderLinks.splice(cursor, 1);
        }
        return { count: 1 };
      },
    },
    dataRetentionJob: {
      findMany: ({ where }: { where: Record<string, unknown> }) =>
        jobs.filter((job) => matchesJob(job, where)),
      findFirst: ({ where }: { where: Record<string, unknown> }) =>
        jobs
          .filter((job) => matchesJob(job, where))
          .sort((left, right) => {
            const run = left.runAfter.getTime() - right.runAfter.getTime();
            return run === 0
              ? left.createdAt.getTime() - right.createdAt.getTime()
              : run;
          })[0] ?? null,
      createMany: ({
        data,
      }: {
        data: Array<
          Omit<
            Job,
            | 'id'
            | 'attempts'
            | 'maxAttempts'
            | 'runAfter'
            | 'lockedAt'
            | 'lockedBy'
            | 'lastError'
            | 'createdAt'
            | 'completedAt'
          > & { status: string }
        >;
      }) => {
        let count = 0;
        for (const item of data) {
          const duplicate = jobs.some(
            (job) =>
              job.organizationId === item.organizationId &&
              job.targetType === item.targetType &&
              job.targetId === item.targetId,
          );
          if (duplicate) continue;
          jobSequence += 1;
          jobs.push({
            id: `job-${jobSequence}`,
            organizationId: item.organizationId,
            targetType: item.targetType,
            targetId: item.targetId,
            storageKey: item.storageKey,
            status: item.status,
            attempts: 0,
            maxAttempts: 5,
            runAfter: new Date(now - 1000),
            lockedAt: null,
            lockedBy: null,
            lastError: null,
            createdAt: new Date(now + jobSequence),
            deletionAuthorizedAt: null,
            completedAt: null,
          });
          count += 1;
        }
        return { count };
      },
      updateMany: ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const matched = jobs.filter((job) => matchesJob(job, where));
        for (const job of matched) applyJobUpdate(job, data);
        return { count: matched.length };
      },
      deleteMany: ({ where }: { where: Record<string, unknown> }) => {
        const matched = jobs.filter((job) => matchesJob(job, where));
        for (const job of matched) {
          const index = jobs.indexOf(job);
          if (index >= 0) jobs.splice(index, 1);
        }
        return { count: matched.length };
      },
    },
    auditLog: {
      create: ({ data }: { data: Record<string, unknown> }) => {
        if (auditShouldThrow) throw new Error('audit store unavailable');
        audits.push(data);
        return data;
      },
    },
  };

  const tails = new Map<string, Promise<void>>();

  function acquireLock(organizationId: string): Promise<() => void> {
    const previous = tails.get(organizationId) ?? Promise.resolve();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    tails.set(
      organizationId,
      previous.then(() => released),
    );
    return previous.then(() => release);
  }

  function clientFor(releases: Array<() => void>) {
    return {
      ...tx,
      $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join(' ');
        if (!sql.includes('FOR UPDATE')) return Promise.resolve([]);
        const organizationId = String(values[0]);
        if (!orgs.some((org) => org.id === organizationId)) {
          return Promise.resolve([]);
        }
        return acquireLock(organizationId).then((release) => {
          releases.push(release);
          return [{ id: organizationId }];
        });
      },
    };
  }

  const prisma = {
    ...tx,
    $transaction: (callback: (value: typeof tx) => Promise<unknown>) => {
      const releases: Array<() => void> = [];
      const saved = snapshot();
      return Promise.resolve(callback(clientFor(releases) as never))
        .then((result) => result)
        .catch((error: unknown) => {
          restore(saved);
          throw error;
        })
        .finally(() => {
          for (const release of releases) release();
        });
    },
    withTenant: (
      _organizationId: string,
      callback: (value: typeof tx) => Promise<unknown>,
    ) => {
      const releases: Array<() => void> = [];
      const saved = snapshot();
      return Promise.resolve(callback(clientFor(releases) as never))
        .then((result) => result)
        .catch((error: unknown) => {
          restore(saved);
          throw error;
        })
        .finally(() => {
          for (const release of releases) release();
        });
    },
  };

  const storage = {
    remove: (key: string) => {
      if (options?.remove) {
        options.remove(key);
        removedKeys.push(key);
        return;
      }
      if (storageFailures > 0) {
        storageFailures -= 1;
        throw new Error('S3 unavailable');
      }
      removedKeys.push(key);
    },
  };

  const service = new RetentionService(prisma as never, storage as never);
  return {
    service,
    orgs,
    conversations,
    files,
    attachments,
    folderLinks,
    jobs,
    audits,
    removedKeys,
    failStorage: () => {
      storageFailures += 1;
    },
    failAudit: () => {
      auditShouldThrow = true;
    },
    allowAudit: () => {
      auditShouldThrow = false;
    },
  };
}

function matchesConversation(
  conversation: { id: string; organizationId: string; lastActivityAt: Date },
  where: Record<string, unknown>,
) {
  if (where.id && !inList(where.id, conversation.id)) return false;
  if (
    where.organizationId &&
    conversation.organizationId !== where.organizationId
  ) {
    return false;
  }
  const activity = where.lastActivityAt as { lt?: Date } | undefined;
  if (activity?.lt && conversation.lastActivityAt >= activity.lt) return false;
  return true;
}

function matchesFile(
  file: { id: string; organizationId: string; createdAt: Date },
  where: Record<string, unknown>,
) {
  if (where.id && !inList(where.id, file.id)) return false;
  if (where.organizationId && file.organizationId !== where.organizationId) {
    return false;
  }
  const createdAt = where.createdAt as { lt?: Date } | undefined;
  if (createdAt?.lt && file.createdAt >= createdAt.lt) return false;
  return true;
}

function inList(filter: unknown, value: string) {
  if (typeof filter === 'string') return filter === value;
  const list = filter as { in?: string[] };
  return list.in ? list.in.includes(value) : false;
}

function applyJobUpdate(job: Job, data: Record<string, unknown>) {
  if (typeof data.status === 'string') job.status = data.status;
  if ('storageKey' in data) job.storageKey = data.storageKey as string | null;
  if ('lastError' in data) job.lastError = data.lastError as string | null;
  if ('lockedBy' in data) job.lockedBy = data.lockedBy as string | null;
  if ('lockedAt' in data) job.lockedAt = data.lockedAt as Date | null;
  if ('completedAt' in data) job.completedAt = data.completedAt as Date | null;
  if ('deletionAuthorizedAt' in data) {
    job.deletionAuthorizedAt = data.deletionAuthorizedAt as Date | null;
  }
  if (data.runAfter instanceof Date) job.runAfter = data.runAfter;
  if (data.attempts && typeof data.attempts === 'object') {
    job.attempts += (data.attempts as { increment: number }).increment;
  } else if (typeof data.attempts === 'number') {
    job.attempts = data.attempts;
  }
}

describe('data retention', () => {
  it('rejects unsupported periods and lets members read while only admins update', async () => {
    const { service } = createHarness();
    await expect(
      service.updateSettings('org-1', 'admin-1', 15, null),
    ).rejects.toThrow(/30, 60, 90, 180, or 365/);
    await expect(service.getSettings('org-1')).resolves.toEqual({
      conversationRetentionDays: 30,
      fileRetentionDays: 30,
    });

    const reflector = {
      getAllAndOverride: (key: string) =>
        key === ROLES_KEY ? [MembershipRole.ADMIN] : undefined,
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);
    expect(() => guard.canActivate(contextFor(MembershipRole.MEMBER))).toThrow(
      ForbiddenException,
    );
    expect(guard.canActivate(contextFor(MembershipRole.ADMIN))).toBe(true);
  });

  it('previews expired archived conversations and files for the active organization', async () => {
    const { service } = createHarness();
    const preview = await service.preview('org-1');
    expect(preview.expiredConversationCount).toBe(1);
    expect(
      preview.conversations.map((conversation) => conversation.id),
    ).toEqual(['old-chat']);
    expect(preview.conversations[0]?.isArchived).toBe(true);
    expect(preview.expiredFileCount).toBe(1);
    expect(preview.files.map((file) => file.filename)).toEqual(['brief.pdf']);
    expect(JSON.stringify(preview)).not.toContain('secret');
    expect(JSON.stringify(preview)).not.toContain('share-secret');
  });

  it('deletes expired conversations without deleting shared files or other organizations', async () => {
    const harness = createHarness();
    await harness.service.processNext();

    expect(
      harness.conversations.map((conversation) => conversation.id),
    ).toEqual(['fresh-chat', 'other-org-chat']);
    expect(harness.files.map((file) => file.id)).toEqual([
      'shared-file',
      'fresh-file',
    ]);
    expect(
      harness.attachments.map((attachment) => attachment.conversationId),
    ).toEqual(['fresh-chat']);
    expect(harness.folderLinks).toHaveLength(1);
    expect(harness.removedKeys).toEqual([]);
    expect(harness.audits[0]).toMatchObject({
      organizationId: 'org-1',
      action: 'conversation.retention_deleted',
      details: { conversationId: 'old-chat', count: 1 },
    });
    expect(JSON.stringify(harness.audits)).not.toContain('secret instructions');
    expect(JSON.stringify(harness.audits)).not.toContain('share-secret');
    expect(JSON.stringify(harness.audits)).not.toContain('hello secret');
  });

  it('retries a failed object deletion and then deletes the file, links, and quota', async () => {
    const harness = createHarness();
    harness.failStorage();
    await harness.service.processNext();
    await harness.service.processNext();
    const fileJob = harness.jobs.find((job) => job.targetId === 'shared-file');
    expect(fileJob?.status).toBe(DataRetentionJobStatus.DELETING);
    expect(fileJob?.deletionAuthorizedAt).toBeInstanceOf(Date);
    expect(fileJob?.storageKey).toBe('clean/org-1/shared-file');
    expect(harness.files.map((file) => file.id)).toContain('shared-file');
    fileJob!.runAfter = new Date(Date.now() - 1000);

    await harness.service.processNext();
    expect(harness.files.map((file) => file.id)).toEqual(['fresh-file']);
    expect(harness.attachments).toEqual([]);
    expect(harness.folderLinks).toEqual([]);
    expect(harness.removedKeys).toEqual(['clean/org-1/shared-file']);
    expect(harness.orgs[0]?.storageBytesUsed).toBe(600n);
    expect(harness.orgs[0]?.storedFileCount).toBe(1);
    expect(
      harness.audits.some((audit) => audit.action === 'file.retention_deleted'),
    ).toBe(true);
    expect(JSON.stringify(harness.audits)).not.toContain('secret extract');
  });

  it('does not create a second job or steal a live lock', async () => {
    const harness = createHarness();
    await harness.service.processNext();
    await harness.service.processNext();
    const conversationJobs = harness.jobs.filter(
      (job) => job.targetId === 'old-chat',
    );
    expect(conversationJobs).toHaveLength(1);
    expect(
      harness.audits.filter(
        (audit) => audit.action === 'conversation.retention_deleted',
      ),
    ).toHaveLength(1);

    harness.jobs.push({
      id: 'live-lock',
      organizationId: 'org-1',
      targetType: DataRetentionTargetType.CONVERSATION,
      targetId: 'fresh-chat',
      storageKey: null,
      status: DataRetentionJobStatus.PROCESSING,
      attempts: 1,
      maxAttempts: 5,
      runAfter: new Date(Date.now() - 1000),
      lockedAt: new Date(),
      lockedBy: 'other-worker',
      lastError: null,
      deletionAuthorizedAt: null,
      createdAt: new Date(),
      completedAt: null,
    });
    await harness.service.processNext();
    expect(
      harness.conversations.map((conversation) => conversation.id),
    ).toContain('fresh-chat');
  });

  it('recovers a stale lock and keeps the conversation when the audit write fails', async () => {
    const harness = createHarness();
    harness.jobs.push({
      id: 'stale-lock',
      organizationId: 'org-1',
      targetType: DataRetentionTargetType.CONVERSATION,
      targetId: 'old-chat',
      storageKey: null,
      status: DataRetentionJobStatus.PROCESSING,
      attempts: 1,
      maxAttempts: 5,
      runAfter: new Date(Date.now() - 1000),
      lockedAt: new Date(Date.now() - 11 * 60 * 1000),
      lockedBy: 'dead-worker',
      lastError: null,
      deletionAuthorizedAt: null,
      createdAt: new Date(now),
      completedAt: null,
    });
    harness.orgs[0].fileRetentionDays = null;
    harness.failAudit();
    await harness.service.processNext();

    expect(
      harness.conversations.map((conversation) => conversation.id),
    ).toContain('old-chat');
    expect(harness.jobs.find((job) => job.id === 'stale-lock')?.status).toBe(
      DataRetentionJobStatus.RETRY,
    );
    expect(harness.audits).toEqual([]);
  });

  it('records a policy change and rolls it back when the audit write fails', async () => {
    const harness = createHarness();
    harness.orgs[0].conversationRetentionDays = null;
    harness.orgs[0].fileRetentionDays = null;
    await expect(
      harness.service.updateSettings('org-1', 'admin-1', 90, 365),
    ).resolves.toEqual({
      conversationRetentionDays: 90,
      fileRetentionDays: 365,
    });
    expect(harness.audits[0]).toMatchObject({
      action: 'organization.retention_policy_updated',
      actorId: 'admin-1',
      organizationId: 'org-1',
      details: {
        previousConversationRetentionDays: null,
        conversationRetentionDays: 90,
        fileRetentionDays: 365,
      },
    });

    harness.failAudit();
    await expect(
      harness.service.updateSettings('org-1', 'admin-1', 30, null),
    ).rejects.toThrow('audit store unavailable');
    expect(harness.orgs[0]?.conversationRetentionDays).toBe(90);
    expect(harness.orgs[0]?.fileRetentionDays).toBe(365);
  });

  it('cancels a queued conversation when retention becomes Never or longer', async () => {
    const harness = createHarness();
    harness.orgs[0].fileRetentionDays = null;
    harness.jobs.push(pendingJob('old-chat'));

    await harness.service.updateSettings('org-1', 'admin-1', null, null);
    expect(harness.jobs).toEqual([]);
    expect(
      harness.conversations.map((conversation) => conversation.id),
    ).toContain('old-chat');

    await harness.service.updateSettings('org-1', 'admin-1', 30, null);
    await harness.service.processNext();
    expect(
      harness.conversations.map((conversation) => conversation.id),
    ).not.toContain('old-chat');
  });

  it('drops a 40-day conversation when the period increases to 365 days', async () => {
    const harness = createHarness();
    harness.orgs[0].fileRetentionDays = null;
    harness.jobs.push(pendingJob('old-chat'));

    await harness.service.updateSettings('org-1', 'admin-1', 365, null);
    expect(harness.jobs).toEqual([]);
    await harness.service.processNext();
    expect(
      harness.conversations.map((conversation) => conversation.id),
    ).toContain('old-chat');
  });

  it('keeps a conversation whose activity moved forward after it was queued', async () => {
    const harness = createHarness();
    harness.orgs[0].fileRetentionDays = null;
    const conversation = harness.conversations.find(
      (item) => item.id === 'old-chat',
    );
    conversation!.lastActivityAt = new Date();
    harness.jobs.push(pendingJob('old-chat'));

    await harness.service.processNext();
    expect(harness.conversations.map((item) => item.id)).toContain('old-chat');
    expect(
      harness.jobs.find((job) => job.targetId === 'old-chat'),
    ).toBeUndefined();
  });

  it('does not let a policy update pass a worker that already holds the organization lock', async () => {
    let releaseRead: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    let reads = 0;
    const harness = createHarness({
      pausePolicyRead: () => {
        reads += 1;
        return reads === 1 ? gate : Promise.resolve();
      },
    });
    harness.orgs[0].fileRetentionDays = null;
    harness.jobs.push(pendingJob('old-chat'));

    const policyUpdate = harness.service.updateSettings(
      'org-1',
      'admin-1',
      null,
      null,
    );
    await waitFor(() => reads === 1);
    const worker = harness.service.processNext();
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseRead();
    await Promise.all([policyUpdate, worker]);

    expect(
      harness.conversations.map((conversation) => conversation.id),
    ).toContain('old-chat');
    expect(
      harness.jobs.find((job) => job.targetId === 'old-chat'),
    ).toBeUndefined();
  });

  it('keeps an authorized file deletion when storage or the audit write fails', async () => {
    const logger = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const harness = createHarness();
    harness.orgs[0].conversationRetentionDays = null;
    harness.failStorage();
    await harness.service.processNext();
    const failed = harness.jobs.find((job) => job.targetId === 'shared-file');
    expect(failed?.status).toBe(DataRetentionJobStatus.DELETING);
    expect(failed?.storageKey).toBe('clean/org-1/shared-file');
    expect(failed?.deletionAuthorizedAt).toBeInstanceOf(Date);
    expect(
      logger.mock.calls.some((call) => String(call[0]).includes('jobId=')),
    ).toBe(true);
    expect(logger.mock.calls.join(' ')).not.toContain(
      'clean/org-1/shared-file',
    );
    expect(logger.mock.calls.join(' ')).not.toContain('secret extract');
    logger.mockRestore();

    failed!.runAfter = new Date(Date.now() - 1000);
    harness.failAudit();
    await harness.service.processNext();
    expect(harness.files.map((file) => file.id)).toContain('shared-file');
    expect(harness.removedKeys).toEqual(['clean/org-1/shared-file']);
    expect(
      harness.jobs.find((job) => job.targetId === 'shared-file')?.status,
    ).toBe(DataRetentionJobStatus.DELETING);

    harness.allowAudit();
    const retry = harness.jobs.find((job) => job.targetId === 'shared-file');
    retry!.runAfter = new Date(Date.now() - 1000);
    await harness.service.processNext();
    expect(harness.files.map((file) => file.id)).toEqual(['fresh-file']);
    expect(harness.orgs[0]?.storedFileCount).toBe(1);
  });

  it('does not reset a failed job on the next poll or let it block another target', async () => {
    const harness = createHarness({
      remove: (key) => {
        if (key.endsWith('shared-file')) throw new Error('S3 unavailable');
      },
    });
    harness.orgs[0].conversationRetentionDays = null;
    harness.files[1].createdAt = new Date(now - 40 * DAY);

    await harness.service.processNext();
    const poison = () =>
      harness.jobs.find((job) => job.targetId === 'shared-file');
    expect(poison()?.status).toBe(DataRetentionJobStatus.DELETING);
    expect(poison()?.attempts).toBe(1);

    await harness.service.processNext();
    expect(harness.files.map((file) => file.id)).toEqual(['shared-file']);
    expect(poison()?.attempts).toBe(1);

    for (let attempt = poison()?.attempts ?? 0; attempt < 5; attempt += 1) {
      const job = poison();
      job!.runAfter = new Date(Date.now() - 1000);
      job!.lockedAt = null;
      await harness.service.processNext();
    }
    const exhausted = poison();
    expect(exhausted?.status).toBe(DataRetentionJobStatus.DELETING);
    expect(exhausted?.attempts).toBe(5);
    expect(exhausted!.runAfter.getTime() - Date.now()).toBeGreaterThan(
      60 * 60 * 1000,
    );
    await harness.service.processNext();
    expect(poison()?.attempts).toBe(5);
    expect(poison()?.status).toBe(DataRetentionJobStatus.DELETING);
  });

  it('leaves a failed conversation job failed until its cooldown elapses', async () => {
    const harness = createHarness();
    harness.orgs[0].fileRetentionDays = null;
    harness.failAudit();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const job = harness.jobs.find((item) => item.targetId === 'old-chat');
      if (job) {
        job.runAfter = new Date(Date.now() - 1000);
        job.lockedAt = null;
      }
      await harness.service.processNext();
    }
    const failed = harness.jobs.find((job) => job.targetId === 'old-chat');
    expect(failed?.status).toBe(DataRetentionJobStatus.FAILED);
    expect(failed?.attempts).toBe(5);
    await harness.service.processNext();
    expect(failed?.status).toBe(DataRetentionJobStatus.FAILED);
    expect(failed?.attempts).toBe(5);
    expect(
      harness.conversations.map((conversation) => conversation.id),
    ).toContain('old-chat');
  });
});

function pendingJob(targetId: string): Job {
  return {
    id: `queued-${targetId}`,
    organizationId: 'org-1',
    targetType: DataRetentionTargetType.CONVERSATION,
    targetId,
    storageKey: null,
    status: DataRetentionJobStatus.PENDING,
    attempts: 0,
    maxAttempts: 5,
    runAfter: new Date(Date.now() - 1000),
    lockedAt: null,
    lockedBy: null,
    lastError: null,
    deletionAuthorizedAt: null,
    createdAt: new Date(now),
    completedAt: null,
  };
}

async function waitFor(predicate: () => boolean) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for the retention lock');
}

function contextFor(role: MembershipRole) {
  const user: AuthUser = {
    id: 'user-1',
    email: 'user@example.com',
    name: 'User',
    emailVerifiedAt: new Date(),
    sessionVersion: 0,
    activeOrganizationId: 'org-1',
    memberships: [
      {
        id: 'membership-1',
        organizationId: 'org-1',
        role,
        suspended: false,
      },
    ],
  };
  return {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as never;
}
