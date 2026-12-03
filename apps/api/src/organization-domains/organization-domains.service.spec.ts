/* eslint-disable @typescript-eslint/require-await -- in-memory fakes match async Prisma methods without awaiting. */
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  OrganizationDomainStatus,
  type OrganizationDomain,
} from '@contexual/database';
import {
  DOMAIN_MESSAGES,
  OrganizationDomainsService,
  challengeRecord,
} from './organization-domains.service';

function row(overrides: Partial<OrganizationDomain> = {}): OrganizationDomain {
  return {
    id: 'dom-1',
    organizationId: 'org-1',
    domain: 'company.com',
    status: OrganizationDomainStatus.PENDING,
    challengeToken: 'token-1',
    challengeExpiresAt: new Date(Date.now() + 86_400_000),
    version: 0,
    joinEnabled: false,
    verifiedAt: null,
    lastCheckedAt: null,
    createdById: 'admin-1',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function fakeDb(initial: OrganizationDomain | null) {
  let current = initial ? { ...initial } : null;
  const requests: Array<{
    userId: string;
    status: string;
    resolutionCode: string | null;
  }> = [{ userId: 'user-1', status: 'PENDING', resolutionCode: null }];
  const db = {
    organizationDomain: {
      findFirst: async ({
        where,
      }: {
        where: { id?: string; organizationId?: string };
      }) => {
        if (!current) return null;
        if (where.id && current.id !== where.id) return null;
        if (
          where.organizationId &&
          current.organizationId !== where.organizationId
        ) {
          return null;
        }
        return { ...current };
      },
      findUnique: async ({ where }: { where: { id: string } }) =>
        current && current.id === where.id ? current : null,
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        if (!current || current.id !== where.id) throw new Error('missing');
        return current;
      },
      findMany: async () => (current ? [current] : []),
      update: async ({
        data,
      }: {
        data: Partial<OrganizationDomain> & { version?: { increment: number } };
      }) => {
        if (!current) throw new Error('missing');
        const version = data.version?.increment
          ? current.version + data.version.increment
          : current.version;
        current = { ...current, ...data, version, updatedAt: new Date() };
        return current;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: {
          id?: string;
          organizationId?: string;
          challengeToken?: string;
          status?: string;
          version?: number;
          challengeExpiresAt?: { gt: Date };
        };
        data: Partial<OrganizationDomain> & { version?: { increment: number } };
      }) => {
        if (!current) return { count: 0 };
        if (where.id && current.id !== where.id) return { count: 0 };
        if (
          where.organizationId &&
          current.organizationId !== where.organizationId
        ) {
          return { count: 0 };
        }
        if (
          where.challengeToken &&
          current.challengeToken !== where.challengeToken
        ) {
          return { count: 0 };
        }
        if (where.status && current.status !== where.status)
          return { count: 0 };
        if (where.version !== undefined && current.version !== where.version) {
          return { count: 0 };
        }
        if (
          where.challengeExpiresAt?.gt &&
          !(current.challengeExpiresAt > where.challengeExpiresAt.gt)
        ) {
          return { count: 0 };
        }
        const version = data.version?.increment
          ? current.version + data.version.increment
          : current.version;
        current = { ...current, ...data, version, updatedAt: new Date() };
        return { count: 1 };
      },
      delete: async () => {
        current = null;
      },
    },
    organizationJoinRequest: {
      findMany: async () =>
        requests.filter((request) => request.status === 'PENDING'),
      updateMany: async ({
        data,
      }: {
        data: { status: string; resolutionCode: string };
      }) => {
        let count = 0;
        for (const request of requests) {
          if (request.status !== 'PENDING') continue;
          request.status = data.status;
          request.resolutionCode = data.resolutionCode;
          count += 1;
        }
        return { count };
      },
    },
    organization: { update: async () => ({}) },
    $queryRaw: async () => (current ? [{ id: current.id }] : []),
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  return {
    db,
    requests,
    read: () => current,
    replace: (next: OrganizationDomain) => {
      current = next;
    },
  };
}

function service(
  state: ReturnType<typeof fakeDb>,
  records: string[] | Promise<string[]>,
) {
  const dns = {
    resolveTxt: jest.fn(async () => records),
  };
  const audit = { record: jest.fn(async () => undefined) };
  const rateLimits = { consume: jest.fn(async () => undefined) };
  return {
    dns,
    audit,
    service: new OrganizationDomainsService(
      state.db as never,
      dns,
      audit as never,
      rateLimits as never,
    ),
  };
}

describe('OrganizationDomainsService', () => {
  it('verifies a matching TXT record and leaves requests disabled', async () => {
    const state = fakeDb(row());
    const {
      service: domains,
      audit,
      dns,
    } = service(state, [challengeRecord('token-1')]);
    const verified = await domains.verify(
      'org-1',
      'admin-1',
      'dom-1',
      '127.0.0.1',
    );
    expect(verified.status).toBe('VERIFIED');
    expect(verified.joinEnabled).toBe(false);
    expect(state.read()?.version).toBe(1);
    expect(dns.resolveTxt).toHaveBeenCalledWith('_promplex-verify.company.com');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'domain.verified' }),
    );
  });

  it('does not query DNS again when the domain is already verified', async () => {
    const state = fakeDb(
      row({
        status: OrganizationDomainStatus.VERIFIED,
        verifiedAt: new Date(),
        version: 2,
      }),
    );
    const { service: domains, dns } = service(state, []);
    const verified = await domains.verify(
      'org-1',
      'admin-1',
      'dom-1',
      '127.0.0.1',
    );
    expect(verified.status).toBe('VERIFIED');
    expect(state.read()?.version).toBe(2);
    expect(dns.resolveTxt).not.toHaveBeenCalled();
  });

  it('records a failed lookup without verifying', async () => {
    const state = fakeDb(row());
    const { service: domains, audit } = service(state, [
      'promplex-verify=other',
    ]);
    await expect(
      domains.verify('org-1', 'admin-1', 'dom-1', '127.0.0.1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(state.read()?.status).toBe('PENDING');
    expect(state.read()?.lastCheckedAt).toBeInstanceOf(Date);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'domain.verification_failed' }),
    );
  });

  it('discards a DNS result when the challenge changed during the lookup', async () => {
    const state = fakeDb(row());
    let release: (records: string[]) => void = () => undefined;
    const pending = new Promise<string[]>((resolve) => {
      release = resolve;
    });
    const { service: domains, dns } = service(state, pending);
    const verifying = domains.verify('org-1', 'admin-1', 'dom-1', '127.0.0.1');
    for (
      let attempt = 0;
      attempt < 20 && dns.resolveTxt.mock.calls.length === 0;
      attempt += 1
    ) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(dns.resolveTxt).toHaveBeenCalled();
    state.replace(row({ challengeToken: 'token-2', version: 1 }));
    release([challengeRecord('token-1')]);
    await expect(verifying).rejects.toThrow(DOMAIN_MESSAGES.challengeChanged);
    expect(state.read()?.challengeToken).toBe('token-2');
    expect(state.read()?.status).toBe('PENDING');
    expect(state.read()?.version).toBe(1);
  });

  it('returns not found for another organization', async () => {
    const state = fakeDb(row());
    const { service: domains, dns } = service(state, []);
    await expect(
      domains.verify('org-2', 'admin-2', 'dom-1', '127.0.0.1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(dns.resolveTxt).not.toHaveBeenCalled();
  });

  it('refuses to enable requests before verification', async () => {
    const state = fakeDb(row());
    const { service: domains } = service(state, []);
    await expect(
      domains.setJoinEnabled('org-1', 'admin-1', 'dom-1', true),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(state.read()?.joinEnabled).toBe(false);
  });

  it('refuses an expired challenge before querying DNS', async () => {
    const state = fakeDb(
      row({ challengeExpiresAt: new Date(Date.now() - 1000) }),
    );
    const { service: domains, dns } = service(state, [
      challengeRecord('token-1'),
    ]);
    await expect(
      domains.verify('org-1', 'admin-1', 'dom-1', '127.0.0.1'),
    ).rejects.toThrow(/expired/i);
    expect(dns.resolveTxt).not.toHaveBeenCalled();
  });

  it('cancels pending requests when the domain is removed', async () => {
    const state = fakeDb(row());
    const { service: domains, audit } = service(state, []);
    await expect(domains.remove('org-1', 'admin-1', 'dom-1')).resolves.toEqual({
      ok: true,
    });
    expect(state.read()).toBeNull();
    expect(state.requests[0]).toMatchObject({
      status: 'CANCELLED',
      resolutionCode: 'domain_removed',
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'domain.removed' }),
    );
  });
});
