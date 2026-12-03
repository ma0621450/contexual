/* eslint-disable @typescript-eslint/require-await -- in-memory fakes match async Prisma methods without awaiting. */
import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  OrganizationDomainStatus,
  OrganizationJoinRequestStatus,
  PlanTier,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import {
  DomainJoinRequestsService,
  JOIN_MESSAGES,
} from './domain-join-requests.service';

const user = {
  id: 'user-1',
  email: 'person@company.com',
  name: 'Person',
  emailVerifiedAt: new Date(),
  sessionVersion: 1,
  activeOrganizationId: null,
  memberships: [],
} satisfies AuthUser;

function harness(options?: {
  email?: string;
  verified?: boolean;
  domain?: { status: OrganizationDomainStatus; joinEnabled: boolean } | null;
  membership?: boolean;
  activeOrganizationId?: string | null;
  memberCount?: number;
  createCount?: number;
}) {
  const request = {
    id: 'req-1',
    organizationId: 'org-1',
    userId: 'user-1',
    domainId: 'dom-1',
    matchedDomain: 'company.com',
    emailAtRequest: 'person@company.com',
    status: OrganizationJoinRequestStatus.PENDING,
    pendingKey: 'org-1:user-1',
    resolutionCode: null as string | null,
    user: {
      id: 'user-1',
      email: options?.email ?? 'person@company.com',
      name: 'Person',
    },
    organization: { name: 'Company' },
  };
  const account = {
    id: 'user-1',
    email: options?.email ?? 'person@company.com',
    name: 'Person',
    emailVerifiedAt: options?.verified === false ? null : new Date(),
    activeOrganizationId:
      options?.activeOrganizationId === undefined
        ? null
        : options.activeOrganizationId,
  };
  let callbackResult: unknown;
  const tx = {
    $queryRaw: async () => [{ id: 'locked' }],
    organization: {
      update: async () => ({ id: 'org-1' }),
      findUnique: async () => ({ planTier: PlanTier.FREE, name: 'Company' }),
    },
    organizationJoinRequest: {
      findUnique: async () => request,
      findFirst: async () => null,
      update: async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(request, data);
        return request;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => ({
        id: 'req-1',
        ...data,
      }),
    },
    organizationDomain: {
      findFirst: async () =>
        options?.domain === null
          ? null
          : {
              id: 'dom-1',
              organizationId: 'org-1',
              domain: 'company.com',
              status:
                options?.domain?.status ?? OrganizationDomainStatus.VERIFIED,
              joinEnabled: options?.domain?.joinEnabled ?? true,
            },
    },
    user: {
      findUnique: async () => account,
      updateMany: async ({
        where,
      }: {
        where: { activeOrganizationId: null };
      }) => {
        if (
          where.activeOrganizationId === null &&
          account.activeOrganizationId === null
        ) {
          account.activeOrganizationId = 'org-1';
          return { count: 1 };
        }
        return { count: 0 };
      },
    },
    membership: {
      findUnique: async () =>
        options?.membership ? { id: 'mem-1', suspended: true } : null,
      count: async () => options?.memberCount ?? 0,
      createMany: async () => ({ count: options?.createCount ?? 1 }),
      findMany: async () => [],
    },
    invite: { count: async () => 0 },
  };
  const prisma = {
    user: { findUnique: async () => account },
    organizationJoinRequest: {
      findFirst: async () => request,
      findMany: async () => [],
    },
    organizationDomain: { findMany: async () => [] },
    membership: { findMany: async () => [] },
    $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => {
      callbackResult = await fn(tx);
      return callbackResult;
    },
  };
  const mail = {
    sendDomainJoinApproved: jest.fn(async () => undefined),
    sendDomainJoinRejected: jest.fn(async () => undefined),
    sendDomainJoinRequested: jest.fn(async () => undefined),
  };
  const service = new DomainJoinRequestsService(
    prisma as never,
    { record: jest.fn(async () => undefined) } as never,
    mail as never,
    { consume: jest.fn(async () => undefined) } as never,
    { get: () => 'http://localhost:3000' } as never,
  );
  return { service, request, mail, callback: () => callbackResult };
}

describe('DomainJoinRequestsService', () => {
  it('requires a verified email before eligibility', async () => {
    const { service } = harness();
    await expect(
      service.eligibility({ ...user, emailVerifiedAt: null }),
    ).rejects.toThrow(JOIN_MESSAGES.emailRequired);
  });

  it('returns a conflict for an organization that is not accepting requests', async () => {
    const { service } = harness({ domain: null });
    await expect(service.create(user, 'org-1')).rejects.toThrow(
      JOIN_MESSAGES.notAccepting,
    );
  });

  it('does not throw inside the approval transaction when the email no longer matches', async () => {
    const { service, request, callback } = harness({
      email: 'other@company.com',
    });
    await expect(
      service.approve('org-1', 'admin-1', 'req-1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(callback()).toMatchObject({ ok: false, httpStatus: 409 });
    expect(request.status).toBe(OrganizationJoinRequestStatus.CANCELLED);
    expect(request.resolutionCode).toBe('email_mismatch');
  });

  it('cancels a suspended member without creating another membership', async () => {
    const { service, request, callback } = harness({ membership: true });
    await expect(service.approve('org-1', 'admin-1', 'req-1')).rejects.toThrow(
      JOIN_MESSAGES.alreadyMember,
    );
    expect(callback()).toMatchObject({ ok: false });
    expect(request.resolutionCode).toBe('already_member');
  });

  it('leaves the request pending when the plan is full', async () => {
    const { service, request } = harness({ memberCount: 3 });
    await expect(
      service.approve('org-1', 'admin-1', 'req-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(request.status).toBe(OrganizationJoinRequestStatus.PENDING);
  });

  it('leaves the request pending when domain join is disabled', async () => {
    const { service, request } = harness({
      domain: { status: OrganizationDomainStatus.VERIFIED, joinEnabled: false },
    });
    await expect(service.approve('org-1', 'admin-1', 'req-1')).rejects.toThrow(
      JOIN_MESSAGES.unavailable,
    );
    expect(request.status).toBe(OrganizationJoinRequestStatus.PENDING);
  });

  it('approves as MEMBER and sets the active organization only when it is empty', async () => {
    const { service, mail } = harness();
    await expect(service.approve('org-1', 'admin-1', 'req-1')).resolves.toEqual(
      {
        ok: true,
        userId: 'user-1',
      },
    );
    expect(mail.sendDomainJoinApproved).toHaveBeenCalledWith(
      expect.objectContaining({ activeOrgChanged: true }),
    );
  });

  it('does not move someone who already has an active organization', async () => {
    const { service, mail } = harness({ activeOrganizationId: 'org-other' });
    await service.approve('org-1', 'admin-1', 'req-1');
    expect(mail.sendDomainJoinApproved).toHaveBeenCalledWith(
      expect.objectContaining({ activeOrgChanged: false }),
    );
  });

  it('treats a lost membership insert as an already-member cancellation', async () => {
    const { service, request, callback } = harness({ createCount: 0 });
    await expect(service.approve('org-1', 'admin-1', 'req-1')).rejects.toThrow(
      JOIN_MESSAGES.alreadyMember,
    );
    expect(callback()).toMatchObject({ ok: false, httpStatus: 409 });
    expect(request.resolutionCode).toBe('already_member');
  });

  it('keeps an approved member visible so onboarding can open that workspace', async () => {
    const createdAt = new Date('2026-12-03T00:00:00.000Z');
    const prisma = {
      user: {
        findUnique: async () => ({
          email: 'person@company.com',
          emailVerifiedAt: new Date(),
        }),
      },
      organizationDomain: {
        findMany: async () => [
          {
            organizationId: 'org-1',
            organization: { id: 'org-1', name: 'Company' },
          },
        ],
      },
      organizationJoinRequest: {
        findMany: async () => [
          {
            id: 'req-approved',
            organizationId: 'org-1',
            status: OrganizationJoinRequestStatus.APPROVED,
            createdAt,
            organization: { id: 'org-1', name: 'Company' },
          },
        ],
      },
      membership: {
        findMany: async () => [{ organizationId: 'org-1', suspended: false }],
      },
    };
    const service = new DomainJoinRequestsService(
      prisma as never,
      { record: async () => undefined } as never,
      {} as never,
      { consume: async () => undefined } as never,
      { get: () => 'http://localhost:3000' } as never,
    );

    await expect(service.eligibility(user)).resolves.toEqual({
      emailDomain: 'company.com',
      matches: [
        {
          organizationId: 'org-1',
          organizationName: 'Company',
          pendingRequest: null,
          lastResolvedStatus: OrganizationJoinRequestStatus.APPROVED,
          joinAvailable: false,
          membership: { suspended: false },
        },
      ],
    });
  });

  it('keeps a rejected non-member visible without treating them as a member', async () => {
    const prisma = {
      user: {
        findUnique: async () => ({
          email: 'person@company.com',
          emailVerifiedAt: new Date(),
        }),
      },
      organizationDomain: {
        findMany: async () => [
          {
            organizationId: 'org-1',
            organization: { id: 'org-1', name: 'Company' },
          },
        ],
      },
      organizationJoinRequest: {
        findMany: async () => [
          {
            id: 'req-rejected',
            organizationId: 'org-1',
            status: OrganizationJoinRequestStatus.REJECTED,
            createdAt: new Date('2026-12-03T00:00:00.000Z'),
            organization: { id: 'org-1', name: 'Company' },
          },
        ],
      },
      membership: { findMany: async () => [] },
    };
    const service = new DomainJoinRequestsService(
      prisma as never,
      { record: async () => undefined } as never,
      {} as never,
      { consume: async () => undefined } as never,
      { get: () => 'http://localhost:3000' } as never,
    );

    await expect(service.eligibility(user)).resolves.toMatchObject({
      matches: [
        {
          organizationId: 'org-1',
          pendingRequest: null,
          lastResolvedStatus: OrganizationJoinRequestStatus.REJECTED,
          joinAvailable: true,
          membership: null,
        },
      ],
    });
  });
});
