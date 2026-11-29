import { randomUUID } from 'crypto';
import {
  ConflictException,
  ForbiddenException,
  ValidationPipe,
} from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  MembershipRole,
  OrganizationDeletionStatus,
  OrganizationExportJobStatus,
  Prisma,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { hashPassword } from '../auth/auth.utils';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { OrganizationDataController } from './organization-data.controller';
import { RequestOrganizationDeletionDto } from './dto/organization-data.dto';
import {
  ORGANIZATION_DELETION_GRACE_MS,
  OrganizationDataService,
} from './organization-data.service';

const PASSWORD = 'correct-horse-battery';
const ACTIVE_EXPORT = ['PENDING', 'PROCESSING', 'READY'];
const ACTIVE_DELETION = ['SCHEDULED', 'PROCESSING'];

describe('organization export and deletion requests', () => {
  let passwordHash = '';

  beforeAll(async () => {
    passwordHash = await hashPassword(PASSWORD);
  });

  it('lets an admin request one export and keeps member and other-org access closed', async () => {
    const harness = createHarness(passwordHash);
    const created = await harness.service.requestExport('org-a', 'admin-a');
    const again = await harness.service.requestExport('org-a', 'admin-a');

    expect(again).toEqual(created);
    expect(created.status).toBe(OrganizationExportJobStatus.PENDING);
    expect(
      harness.exports.filter((job) => job.organizationId === 'org-a'),
    ).toHaveLength(1);
    expect(harness.audits).toEqual([
      expect.objectContaining({
        organizationId: 'org-a',
        actorId: 'admin-a',
        action: 'organization.export_requested',
        details: expect.objectContaining({ jobId: created.id }) as object,
      }),
    ]);
    expect(publicKeys(created)).toEqual([
      'byteSize',
      'completedAt',
      'createdAt',
      'expiresAt',
      'id',
      'status',
    ]);
    expect(JSON.stringify(created)).not.toContain('storage-secret');
    expect(JSON.stringify(harness.audits)).not.toContain(PASSWORD);

    await expect(
      harness.service.requestExport('org-a', 'member-a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      harness.service.requestExport('org-b', 'admin-a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(
      harness.exports.filter((job) => job.organizationId === 'org-a'),
    ).toHaveLength(1);
    await expect(
      harness.service.getExport('org-a', 'admin-a'),
    ).resolves.toMatchObject({ id: created.id });
    const other = await harness.service.getExport('org-b', 'admin-b');
    expect(other?.id).toBe('export-b');
    expect(other?.byteSize).toBe('12');
    expect(JSON.stringify(other)).not.toContain('storage-secret');
  });

  it('rejects a bad confirmation or password and schedules one deletion seven days out', async () => {
    const harness = createHarness(passwordHash);
    await expect(
      harness.service.requestDeletion(
        'org-a',
        'admin-a',
        'wrong-slug',
        PASSWORD,
      ),
    ).rejects.toThrow('Organization confirmation does not match');
    await expect(
      harness.service.requestDeletion('org-a', 'admin-a', 'org-a-slug', 'nope'),
    ).rejects.toThrow('Current password is incorrect');
    expect(harness.deletions).toHaveLength(0);
    expect(harness.audits).toHaveLength(0);

    const before = Date.now();
    const created = await harness.service.requestDeletion(
      'org-a',
      'admin-a',
      'org-a-slug',
      PASSWORD,
    );
    const duplicate = await harness.service.requestDeletion(
      'org-a',
      'admin-a',
      '  org-a-slug  ',
      PASSWORD,
    );

    expect(duplicate.id).toBe(created.id);
    expect(created.status).toBe(OrganizationDeletionStatus.SCHEDULED);
    expect(created.scheduledFor.getTime()).toBeGreaterThanOrEqual(
      before + ORGANIZATION_DELETION_GRACE_MS - 1000,
    );
    expect(created.scheduledFor.getTime()).toBeLessThanOrEqual(
      Date.now() + ORGANIZATION_DELETION_GRACE_MS + 1000,
    );
    expect(harness.deletions).toHaveLength(1);
    expect(harness.deletions[0]?.runAfter).toEqual(created.scheduledFor);
    expect(harness.deletions[0]?.confirmationHash).toMatch(/^[a-f0-9]{64}$/);
    expect(harness.deletions[0]?.confirmationHash).not.toContain(PASSWORD);
    expect(
      harness.organizations.map((organization) => organization.id),
    ).toEqual(['org-a', 'org-b']);
    expect(harness.audits.map((audit) => audit.action)).toEqual([
      'organization.deletion_requested',
    ]);
    expect(publicKeys(created)).toEqual([
      'cancelledAt',
      'createdAt',
      'id',
      'scheduledFor',
      'status',
    ]);
    expect(JSON.stringify(created)).not.toContain(
      harness.deletions[0]?.confirmationHash ?? 'missing-hash',
    );
  });

  it('cancels only a scheduled request and rolls the request back when the audit write fails', async () => {
    const harness = createHarness(passwordHash);
    const created = await harness.service.requestDeletion(
      'org-a',
      'admin-a',
      'org-a-slug',
      PASSWORD,
    );
    const cancelled = await harness.service.cancelDeletion('org-a', 'admin-a');
    expect(cancelled).toMatchObject({
      id: created.id,
      status: OrganizationDeletionStatus.CANCELLED,
    });
    expect(cancelled.cancelledAt).toBeInstanceOf(Date);
    await expect(
      harness.service.cancelDeletion('org-a', 'admin-a'),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      harness.service.cancelDeletion('org-a', 'member-a'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(harness.deletions[0]?.status).toBe(
      OrganizationDeletionStatus.CANCELLED,
    );

    const replacement = await harness.service.requestDeletion(
      'org-a',
      'admin-a',
      'org-a-slug',
      PASSWORD,
    );
    expect(replacement.id).not.toBe(created.id);
    expect(
      harness.deletions.filter((request) => request.status === 'SCHEDULED'),
    ).toHaveLength(1);

    const active = harness.deletions.find(
      (request) => request.id === replacement.id,
    );
    if (!active) throw new Error('replacement request missing');
    active.status = OrganizationDeletionStatus.PROCESSING;
    await expect(
      harness.service.cancelDeletion('org-a', 'admin-a'),
    ).rejects.toThrow('can no longer be cancelled');
    expect(active.status).toBe(OrganizationDeletionStatus.PROCESSING);
    const duringProcessing = await harness.service.requestDeletion(
      'org-a',
      'admin-a',
      'org-a-slug',
      PASSWORD,
    );
    expect(duringProcessing.id).toBe(replacement.id);

    harness.failNextAudit = true;
    await expect(
      harness.service.requestExport('org-a', 'admin-a'),
    ).rejects.toThrow('audit failed');
    expect(harness.exports).toHaveLength(1);
    expect(
      harness.audits.some(
        (audit) => audit.action === 'organization.export_requested',
      ),
    ).toBe(false);
  });

  it('does not create two active requests when the calls overlap', async () => {
    const harness = createHarness(passwordHash);
    const [first, second] = await Promise.all([
      harness.service.requestExport('org-a', 'admin-a'),
      harness.service.requestExport('org-a', 'admin-a'),
    ]);
    expect(first.id).toBe(second.id);
    expect(
      harness.exports.filter((job) => job.organizationId === 'org-a'),
    ).toHaveLength(1);

    const [deletion, repeated] = await Promise.all([
      harness.service.requestDeletion(
        'org-a',
        'admin-a',
        'org-a-slug',
        PASSWORD,
      ),
      harness.service.requestDeletion(
        'org-a',
        'admin-a',
        'org-a-slug',
        PASSWORD,
      ),
    ]);
    expect(deletion.id).toBe(repeated.id);
    expect(
      harness.deletions.filter((request) =>
        ACTIVE_DELETION.includes(request.status),
      ),
    ).toHaveLength(1);
  });

  it('rejects invalid bodies and closes the routes to members and anonymous callers', async () => {
    const empty = await validate(
      plainToInstance(RequestOrganizationDeletionDto, {
        organizationId: 'org-b',
      }),
    );
    expect(empty.map((error) => error.property).sort()).toEqual([
      'currentPassword',
      'slug',
    ]);
    const pipe = new ValidationPipe({ whitelist: true, transform: true });
    const valid = (await pipe.transform(
      {
        slug: '  org-a-slug  ',
        currentPassword: PASSWORD,
        organizationId: 'org-b',
      },
      { type: 'body', metatype: RequestOrganizationDeletionDto },
    )) as RequestOrganizationDeletionDto;
    expect(await validate(valid)).toEqual([]);
    expect(valid.slug).toBe('org-a-slug');
    expect(valid).not.toHaveProperty('organizationId');

    const reflector = new Reflector();
    const guard = new RolesGuard(reflector);
    function requestDeletion() {
      return undefined;
    }
    expect(
      guard.canActivate(contextFor(MembershipRole.ADMIN, requestDeletion)),
    ).toBe(true);
    expect(() =>
      guard.canActivate(contextFor(MembershipRole.MEMBER, requestDeletion)),
    ).toThrow(ForbiddenException);
    expect(() =>
      guard.canActivate(
        contextFor(MembershipRole.ADMIN, requestDeletion, null),
      ),
    ).toThrow('Authentication required');
    expect(reflector.get(ROLES_KEY, OrganizationDataController)).toEqual([
      MembershipRole.ADMIN,
    ]);
    expect(
      Reflect.getMetadata(GUARDS_METADATA, OrganizationDataController),
    ).toEqual(expect.arrayContaining([expect.any(Function)]));

    const calls: Array<unknown[]> = [];
    const controller = new OrganizationDataController({
      requestDeletion: (...args: unknown[]) => {
        calls.push(args);
        return Promise.resolve({ id: 'request-1' });
      },
    } as never);
    await controller.requestDeletion('org-a', { id: 'admin-a' } as AuthUser, {
      slug: 'org-a-slug',
      currentPassword: PASSWORD,
    });
    expect(calls).toEqual([['org-a', 'admin-a', 'org-a-slug', PASSWORD]]);
  });
});

type ExportJob = {
  id: string;
  organizationId: string;
  requestedById: string;
  status: string;
  runAfter: Date;
  storageKey: string | null;
  byteSize: bigint | null;
  expiresAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

type DeletionJob = {
  id: string;
  organizationId: string;
  requestedById: string;
  status: string;
  scheduledFor: Date;
  cancelledAt: Date | null;
  runAfter: Date;
  confirmationHash: string;
  createdAt: Date;
  updatedAt: Date;
};

type AuditRow = {
  organizationId: string;
  actorId: string;
  action: string;
  details: Record<string, string>;
};

function createHarness(passwordHash: string) {
  const state = {
    failNextAudit: false,
    organizations: [
      { id: 'org-a', slug: 'org-a-slug' },
      { id: 'org-b', slug: 'org-b-slug' },
    ],
    users: [
      { id: 'admin-a', passwordHash },
      { id: 'admin-b', passwordHash },
      { id: 'member-a', passwordHash },
    ],
    memberships: [
      {
        id: 'membership-admin-a',
        organizationId: 'org-a',
        userId: 'admin-a',
        role: MembershipRole.ADMIN,
        suspended: false,
      },
      {
        id: 'membership-member-a',
        organizationId: 'org-a',
        userId: 'member-a',
        role: MembershipRole.MEMBER,
        suspended: false,
      },
      {
        id: 'membership-admin-b',
        organizationId: 'org-b',
        userId: 'admin-b',
        role: MembershipRole.ADMIN,
        suspended: false,
      },
    ],
    exports: [
      {
        id: 'export-b',
        organizationId: 'org-b',
        requestedById: 'admin-b',
        status: OrganizationExportJobStatus.READY,
        runAfter: new Date(),
        storageKey: 'storage-secret',
        byteSize: BigInt(12),
        expiresAt: new Date('2026-12-01T00:00:00.000Z'),
        completedAt: new Date('2026-11-24T00:00:00.000Z'),
        createdAt: new Date('2026-11-23T00:00:00.000Z'),
        updatedAt: new Date('2026-11-23T00:00:00.000Z'),
      },
    ] as ExportJob[],
    deletions: [] as DeletionJob[],
    audits: [] as AuditRow[],
  };
  let tail = Promise.resolve();
  const run = <T>(work: () => Promise<T>) => {
    const result = tail.then(work, work);
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const snapshot = () => structuredClone(state);

  function txFor(organizationId: string) {
    return {
      $queryRaw: () =>
        Promise.resolve(
          state.organizations.some(
            (organization) => organization.id === organizationId,
          )
            ? [{ id: organizationId }]
            : [],
        ),
      organization: {
        findUnique: ({ where }: { where: { id: string } }) =>
          Promise.resolve(
            state.organizations.find(
              (organization) => organization.id === where.id,
            ) ?? null,
          ),
        delete: () =>
          Promise.reject(new Error('organization delete is out of scope')),
        deleteMany: () =>
          Promise.reject(new Error('organization delete is out of scope')),
      },
      membership: {
        findFirst: ({
          where,
        }: {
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
                membership.organizationId === where.organizationId &&
                membership.userId === where.userId &&
                membership.role === where.role &&
                membership.suspended === where.suspended,
            ) ?? null,
          ),
      },
      organizationExportJob: {
        findFirst: ({
          where,
          orderBy,
        }: {
          where: { organizationId: string; status?: { in: string[] } };
          orderBy?: { createdAt: 'desc' };
        }) => Promise.resolve(findJob(state.exports, where, orderBy) ?? null),
        create: ({
          data,
        }: {
          data: {
            organizationId: string;
            requestedById: string;
            status: string;
            runAfter: Date;
          };
        }) => {
          if (
            state.exports.some(
              (job) =>
                job.organizationId === data.organizationId &&
                ACTIVE_EXPORT.includes(job.status),
            )
          ) {
            throw new Prisma.PrismaClientKnownRequestError(
              'Unique constraint failed',
              { code: 'P2002', clientVersion: 'test' },
            );
          }
          const now = new Date();
          const job: ExportJob = {
            id: randomUUID(),
            organizationId: data.organizationId,
            requestedById: data.requestedById,
            status: data.status,
            runAfter: data.runAfter,
            storageKey: null,
            byteSize: null,
            expiresAt: null,
            completedAt: null,
            createdAt: now,
            updatedAt: now,
          };
          state.exports.push(job);
          return Promise.resolve(job);
        },
      },
      organizationDeletionRequest: {
        findFirst: ({
          where,
          orderBy,
        }: {
          where: { organizationId: string; status?: string | { in: string[] } };
          orderBy?: { createdAt: 'desc' };
        }) => Promise.resolve(findJob(state.deletions, where, orderBy) ?? null),
        create: ({
          data,
        }: {
          data: {
            organizationId: string;
            requestedById: string;
            status: string;
            scheduledFor: Date;
            runAfter: Date;
            confirmationHash: string;
          };
        }) => {
          if (
            state.deletions.some(
              (job) =>
                job.organizationId === data.organizationId &&
                ACTIVE_DELETION.includes(job.status),
            )
          ) {
            throw new Prisma.PrismaClientKnownRequestError(
              'Unique constraint failed',
              { code: 'P2002', clientVersion: 'test' },
            );
          }
          const now = new Date();
          const job: DeletionJob = {
            id: randomUUID(),
            organizationId: data.organizationId,
            requestedById: data.requestedById,
            status: data.status,
            scheduledFor: data.scheduledFor,
            cancelledAt: null,
            runAfter: data.runAfter,
            confirmationHash: data.confirmationHash,
            createdAt: now,
            updatedAt: now,
          };
          state.deletions.push(job);
          return Promise.resolve(job);
        },
        updateMany: ({
          where,
          data,
        }: {
          where: { id: string; organizationId: string; status: string };
          data: { status: string; cancelledAt: Date };
        }) => {
          const matches = state.deletions.filter(
            (job) =>
              job.id === where.id &&
              job.organizationId === where.organizationId &&
              job.status === where.status,
          );
          for (const job of matches) {
            job.status = data.status;
            job.cancelledAt = data.cancelledAt;
            job.updatedAt = new Date();
          }
          return Promise.resolve({ count: matches.length });
        },
      },
      auditLog: {
        create: ({
          data,
        }: {
          data: {
            organizationId: string;
            actorId: string;
            action: string;
            details: Record<string, string>;
          };
        }) => {
          if (state.failNextAudit) {
            state.failNextAudit = false;
            throw new Error('audit failed');
          }
          state.audits.push(data);
          return Promise.resolve(data);
        },
      },
    };
  }

  const prisma = {
    user: {
      findUnique: ({ where }: { where: { id: string } }) =>
        Promise.resolve(
          state.users.find((user) => user.id === where.id) ?? null,
        ),
    },
    withTenant: <T>(
      organizationId: string,
      operation: (tx: ReturnType<typeof txFor>) => Promise<T>,
    ) =>
      run(async () => {
        const saved = snapshot();
        try {
          return await operation(txFor(organizationId));
        } catch (error) {
          state.exports.splice(0, state.exports.length, ...saved.exports);
          state.deletions.splice(0, state.deletions.length, ...saved.deletions);
          state.audits.splice(0, state.audits.length, ...saved.audits);
          state.failNextAudit = saved.failNextAudit;
          throw error;
        }
      }),
  };

  return {
    service: new OrganizationDataService(prisma as never),
    organizations: state.organizations,
    exports: state.exports,
    deletions: state.deletions,
    audits: state.audits,
    get failNextAudit() {
      return state.failNextAudit;
    },
    set failNextAudit(value: boolean) {
      state.failNextAudit = value;
    },
  };
}

function findJob<
  T extends { organizationId: string; status: string; createdAt: Date },
>(
  jobs: T[],
  where: { organizationId: string; status?: string | { in: string[] } },
  orderBy?: { createdAt: 'desc' },
) {
  const matches = jobs.filter((job) => {
    if (job.organizationId !== where.organizationId) return false;
    if (!where.status) return true;
    if (typeof where.status === 'string') return job.status === where.status;
    return where.status.in.includes(job.status);
  });
  if (orderBy?.createdAt === 'desc') {
    matches.sort(
      (left, right) => right.createdAt.getTime() - left.createdAt.getTime(),
    );
  }
  return matches[0];
}

function publicKeys(value: object) {
  return Object.keys(value).sort();
}

function contextFor(
  role: MembershipRole,
  handler: unknown,
  user: AuthUser | null = {
    id: 'admin-a',
    email: 'admin@example.com',
    name: 'Admin',
    emailVerifiedAt: new Date(),
    sessionVersion: 0,
    activeOrganizationId: 'org-a',
    memberships: [
      {
        id: 'membership-admin-a',
        organizationId: 'org-a',
        role,
        suspended: false,
      },
    ],
  },
) {
  return {
    getHandler: () => handler,
    getClass: () => OrganizationDataController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as never;
}
