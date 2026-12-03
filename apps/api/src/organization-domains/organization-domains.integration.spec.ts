/* eslint-disable @typescript-eslint/require-await -- test doubles match async collaborators without awaiting. */
import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  MembershipRole,
  OrganizationDomainStatus,
  OrganizationJoinRequestStatus,
  createPrismaClient,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { loadTestDatabaseUrl } from '../test-database';
import { DomainJoinRequestsService } from './domain-join-requests.service';
import type { DomainDnsLookup } from './domain-dns.lookup';
import { challengeRecord } from './organization-domains.service';
import { OrganizationDomainsService } from './organization-domains.service';

const databaseUrl = loadTestDatabaseUrl();
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('organization domains against PostgreSQL', () => {
  const prisma = createPrismaClient();
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const domainName = `corp-${suffix}.com`;
  const orgA = `dom-org-a-${suffix}`;
  const orgB = `dom-org-b-${suffix}`;
  const adminA = `dom-admin-a-${suffix}`;
  const adminB = `dom-admin-b-${suffix}`;
  const employee = `dom-employee-${suffix}`;
  const employeeEmail = `person@${domainName}`;
  const audit = { record: jest.fn(async () => undefined) };
  const mail = {
    sendDomainJoinRequested: jest.fn(async () => undefined),
    sendDomainJoinApproved: jest.fn(async () => undefined),
    sendDomainJoinRejected: jest.fn(async () => undefined),
  };
  const rates = { consume: jest.fn(async () => undefined) };
  const config = { get: () => 'http://localhost:3000' };
  const dns: DomainDnsLookup = { resolveTxt: async () => [] };
  const domains = new OrganizationDomainsService(
    prisma as never,
    dns,
    audit as never,
    rates as never,
  );
  const requests = new DomainJoinRequestsService(
    prisma as never,
    audit as never,
    mail as never,
    rates as never,
    config as never,
  );

  function auth(id: string, email: string): AuthUser {
    return {
      id,
      email,
      name: 'Person',
      emailVerifiedAt: new Date(),
      sessionVersion: 1,
      activeOrganizationId: null,
      memberships: [],
    };
  }

  beforeAll(async () => {
    await prisma.user.createMany({
      data: [
        {
          id: adminA,
          email: `${adminA}@${domainName}`,
          passwordHash: 'x',
          name: 'Admin A',
          emailVerifiedAt: new Date(),
        },
        {
          id: adminB,
          email: `${adminB}@${domainName}`,
          passwordHash: 'x',
          name: 'Admin B',
          emailVerifiedAt: new Date(),
        },
        {
          id: employee,
          email: employeeEmail,
          passwordHash: 'x',
          name: 'Employee',
          emailVerifiedAt: new Date(),
        },
      ],
    });
    await prisma.organization.createMany({
      data: [
        { id: orgA, name: 'Org A', slug: orgA },
        { id: orgB, name: 'Org B', slug: orgB },
      ],
    });
    await prisma.membership.createMany({
      data: [
        { userId: adminA, organizationId: orgA, role: MembershipRole.ADMIN },
        { userId: adminB, organizationId: orgB, role: MembershipRole.ADMIN },
      ],
    });
  });

  afterEach(async () => {
    await prisma.organizationJoinRequest.deleteMany({
      where: { organizationId: { in: [orgA, orgB] } },
    });
    await prisma.organizationDomain.deleteMany({
      where: { organizationId: { in: [orgA, orgB] } },
    });
    await prisma.membership.deleteMany({
      where: {
        organizationId: { in: [orgA, orgB] },
        userId: { notIn: [adminA, adminB] },
      },
    });
    await prisma.user.deleteMany({
      where: {
        id: { notIn: [adminA, adminB, employee] },
        email: { endsWith: `@${domainName}` },
      },
    });
    await prisma.user.update({
      where: { id: employee },
      data: { email: employeeEmail, activeOrganizationId: null },
    });
  });

  afterAll(async () => {
    await prisma.organizationJoinRequest.deleteMany({
      where: { organizationId: { in: [orgA, orgB] } },
    });
    await prisma.organizationDomain.deleteMany({
      where: { organizationId: { in: [orgA, orgB] } },
    });
    await prisma.membership.deleteMany({
      where: { organizationId: { in: [orgA, orgB] } },
    });
    await prisma.organization.deleteMany({
      where: { id: { in: [orgA, orgB] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: [adminA, adminB, employee] } },
    });
    await prisma.$disconnect();
  });

  async function claim(
    organizationId: string,
    actorId: string,
    name = domainName,
  ) {
    return domains.add(organizationId, actorId, name);
  }

  it('lets only one organization claim a live domain', async () => {
    await claim(orgA, adminA);
    await expect(claim(orgB, adminB)).rejects.toBeInstanceOf(ConflictException);
    await prisma.organizationDomain.deleteMany({
      where: { domain: domainName },
    });
  });

  it('lets another organization claim an expired pending domain', async () => {
    await prisma.organizationDomain.create({
      data: {
        organizationId: orgA,
        domain: domainName,
        status: OrganizationDomainStatus.PENDING,
        challengeToken: 'expired-token',
        challengeExpiresAt: new Date(Date.now() - 1000),
        createdById: adminA,
      },
    });
    const claimed = await claim(orgB, adminB);
    expect(claimed.domain).toBe(domainName);
    expect(claimed.status).toBe('PENDING');
    const row = await prisma.organizationDomain.findUnique({
      where: { domain: domainName },
    });
    expect(row?.organizationId).toBe(orgB);
    await prisma.organizationDomain.deleteMany({
      where: { domain: domainName },
    });
  });

  it('keeps a verified domain reserved', async () => {
    const added = await claim(orgA, adminA);
    await prisma.organizationDomain.update({
      where: { id: added.id },
      data: {
        status: OrganizationDomainStatus.VERIFIED,
        verifiedAt: new Date(),
        joinEnabled: true,
      },
    });
    await expect(claim(orgB, adminB)).rejects.toBeInstanceOf(ConflictException);
    await prisma.organizationDomain.deleteMany({
      where: { domain: domainName },
    });
  });

  it('does not let another organization verify, approve, or reject', async () => {
    const added = await claim(orgA, adminA);
    await prisma.organizationDomain.update({
      where: { id: added.id },
      data: {
        status: OrganizationDomainStatus.VERIFIED,
        verifiedAt: new Date(),
        joinEnabled: true,
      },
    });
    await expect(
      domains.verify(orgB, adminB, added.id, '127.0.0.1'),
    ).rejects.toBeInstanceOf(NotFoundException);
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    await expect(
      requests.approve(orgB, adminB, created.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      requests.reject(orgB, adminB, created.id),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect((await domains.list(orgB)).domains).toEqual([]);
    expect((await requests.list(orgB)).requests).toEqual([]);
    await prisma.organizationJoinRequest.deleteMany({
      where: { organizationId: orgA },
    });
    await prisma.organizationDomain.deleteMany({
      where: { domain: domainName },
    });
  });

  it('persists an email-mismatch cancellation after the 409', async () => {
    const added = await claim(orgA, adminA);
    await prisma.organizationDomain.update({
      where: { id: added.id },
      data: {
        status: OrganizationDomainStatus.VERIFIED,
        verifiedAt: new Date(),
        joinEnabled: true,
        version: { increment: 1 },
      },
    });
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    await prisma.user.update({
      where: { id: employee },
      data: { email: `moved-${suffix}@other.com` },
    });
    await expect(
      requests.approve(orgA, adminA, created.id),
    ).rejects.toBeInstanceOf(ConflictException);
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    expect(stored?.status).toBe(OrganizationJoinRequestStatus.CANCELLED);
    expect(stored?.resolutionCode).toBe('email_mismatch');
    expect(
      await prisma.membership.count({
        where: { userId: employee, organizationId: orgA },
      }),
    ).toBe(0);
    await prisma.user.update({
      where: { id: employee },
      data: { email: employeeEmail },
    });
    await prisma.organizationJoinRequest.deleteMany({
      where: { organizationId: orgA },
    });
    await prisma.organizationDomain.deleteMany({
      where: { domain: domainName },
    });
  });

  it('creates one membership when approval races an existing invite join', async () => {
    const added = await claim(orgA, adminA);
    await prisma.organizationDomain.update({
      where: { id: added.id },
      data: {
        status: OrganizationDomainStatus.VERIFIED,
        verifiedAt: new Date(),
        joinEnabled: true,
      },
    });
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    await prisma.membership.create({
      data: {
        userId: employee,
        organizationId: orgA,
        role: MembershipRole.MEMBER,
      },
    });
    await expect(requests.approve(orgA, adminA, created.id)).rejects.toThrow(
      'You already belong to this organization',
    );
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    expect(stored?.status).toBe(OrganizationJoinRequestStatus.CANCELLED);
    expect(stored?.resolutionCode).toBe('already_member');
    expect(
      await prisma.membership.count({
        where: { userId: employee, organizationId: orgA },
      }),
    ).toBe(1);
    await prisma.membership.deleteMany({
      where: { userId: employee, organizationId: orgA },
    });
    await prisma.organizationJoinRequest.deleteMany({
      where: { organizationId: orgA },
    });
    await prisma.organizationDomain.deleteMany({
      where: { domain: domainName },
    });
  });

  it('discards a verify result that finishes after regenerate', async () => {
    const added = await claim(orgA, adminA);
    const gate = new DeferredDns();
    const gated = new OrganizationDomainsService(
      prisma as never,
      gate,
      audit as never,
      rates as never,
    );
    const verifying = gated.verify(orgA, adminA, added.id, '127.0.0.1');
    await gate.entered;
    await domains.regenerate(orgA, adminA, added.id);
    gate.release([challengeRecord(added.challengeRecord.split('=')[1] ?? '')]);
    await expect(verifying).rejects.toBeInstanceOf(ConflictException);
    const stored = await prisma.organizationDomain.findUnique({
      where: { id: added.id },
    });
    expect(stored?.status).toBe(OrganizationDomainStatus.PENDING);
    expect(stored?.challengeToken).not.toBe(
      added.challengeRecord.replace('promplex-verify=', ''),
    );
    await prisma.organizationDomain.deleteMany({ where: { id: added.id } });
  });

  it('does not recreate a domain deleted during verification', async () => {
    const added = await claim(orgA, adminA);
    const gate = new DeferredDns();
    const gated = new OrganizationDomainsService(
      prisma as never,
      gate,
      audit as never,
      rates as never,
    );
    const verifying = gated.verify(orgA, adminA, added.id, '127.0.0.1');
    await gate.entered;
    await domains.remove(orgA, adminA, added.id);
    gate.release([added.challengeRecord]);
    await expect(verifying).rejects.toBeInstanceOf(NotFoundException);
    expect(
      await prisma.organizationDomain.findUnique({ where: { id: added.id } }),
    ).toBeNull();
  });

  it('serializes approval against user cancellation', async () => {
    const added = await claim(orgA, adminA);
    await prisma.organizationDomain.update({
      where: { id: added.id },
      data: {
        status: OrganizationDomainStatus.VERIFIED,
        verifiedAt: new Date(),
        joinEnabled: true,
      },
    });
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    const results = await Promise.allSettled([
      requests.approve(orgA, adminA, created.id),
      requests.cancel(auth(employee, employeeEmail), created.id),
    ]);
    const memberships = await prisma.membership.count({
      where: { userId: employee, organizationId: orgA },
    });
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    const approveResult = results[0];
    if (approveResult?.status === 'fulfilled') {
      expect(memberships).toBe(1);
      expect(stored?.status).toBe(OrganizationJoinRequestStatus.APPROVED);
      expect(results[1]?.status).toBe('rejected');
    } else {
      expect(memberships).toBe(0);
      expect(stored?.status).toBe(OrganizationJoinRequestStatus.CANCELLED);
      expect(stored?.resolutionCode).toBe('user_cancelled');
    }
    expect(
      stored?.status === OrganizationJoinRequestStatus.APPROVED &&
        stored.resolutionCode === 'user_cancelled',
    ).toBe(false);
    await prisma.membership.deleteMany({
      where: { userId: employee, organizationId: orgA },
    });
    await prisma.user.update({
      where: { id: employee },
      data: { activeOrganizationId: null },
    });
    await prisma.organizationJoinRequest.deleteMany({
      where: { organizationId: orgA },
    });
    await prisma.organizationDomain.deleteMany({
      where: { domain: domainName },
    });
  });

  it('blocks approval when join is disabled and keeps the request pending', async () => {
    const added = await claim(orgA, adminA);
    await prisma.organizationDomain.update({
      where: { id: added.id },
      data: {
        status: OrganizationDomainStatus.VERIFIED,
        verifiedAt: new Date(),
        joinEnabled: false,
      },
    });
    const created = await requests
      .create(auth(employee, employeeEmail), orgA)
      .catch(async () => {
        await prisma.organizationDomain.update({
          where: { id: added.id },
          data: { joinEnabled: true },
        });
        return requests.create(auth(employee, employeeEmail), orgA);
      });
    await domains.setJoinEnabled(orgA, adminA, added.id, false);
    await expect(
      requests.approve(orgA, adminA, created.id),
    ).rejects.toBeInstanceOf(ConflictException);
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    expect(stored?.status).toBe(OrganizationJoinRequestStatus.PENDING);
    expect(
      await prisma.membership.count({
        where: { userId: employee, organizationId: orgA },
      }),
    ).toBe(0);
    await prisma.organizationJoinRequest.deleteMany({
      where: { organizationId: orgA },
    });
    await prisma.organizationDomain.deleteMany({
      where: { domain: domainName },
    });
  });

  it('rejects a second open request for the same person', async () => {
    const added = await claim(orgA, adminA);
    await prisma.organizationDomain.update({
      where: { id: added.id },
      data: {
        status: OrganizationDomainStatus.VERIFIED,
        verifiedAt: new Date(),
        joinEnabled: true,
      },
    });
    await requests.create(auth(employee, employeeEmail), orgA);
    await expect(
      requests.create(auth(employee, employeeEmail), orgA),
    ).rejects.toBeInstanceOf(ConflictException);
    const open = await prisma.organizationJoinRequest.findFirstOrThrow({
      where: { userId: employee, organizationId: orgA },
    });
    await requests.cancel(auth(employee, employeeEmail), open.id);
    const again = await requests.create(auth(employee, employeeEmail), orgA);
    expect(again.id).not.toBe(open.id);
    const rows = await prisma.organizationJoinRequest.findMany({
      where: { userId: employee, organizationId: orgA },
    });
    expect(rows.filter((row) => row.pendingKey === null)).toHaveLength(1);
    expect(rows.filter((row) => row.pendingKey !== null)).toHaveLength(1);
    await prisma.organizationJoinRequest.deleteMany({
      where: { organizationId: orgA },
    });
    await prisma.organizationDomain.deleteMany({
      where: { domain: domainName },
    });
  });

  it('refuses approval when the free plan is full and leaves the request pending', async () => {
    const added = await claim(orgA, adminA);
    await prisma.organizationDomain.update({
      where: { id: added.id },
      data: {
        status: OrganizationDomainStatus.VERIFIED,
        verifiedAt: new Date(),
        joinEnabled: true,
      },
    });
    const fillerA = `dom-fill-a-${suffix}`;
    const fillerB = `dom-fill-b-${suffix}`;
    await prisma.user.createMany({
      data: [
        {
          id: fillerA,
          email: `${fillerA}@${domainName}`,
          passwordHash: 'x',
          name: 'Fill A',
        },
        {
          id: fillerB,
          email: `${fillerB}@${domainName}`,
          passwordHash: 'x',
          name: 'Fill B',
        },
      ],
    });
    await prisma.membership.createMany({
      data: [
        { userId: fillerA, organizationId: orgA, role: MembershipRole.MEMBER },
        { userId: fillerB, organizationId: orgA, role: MembershipRole.MEMBER },
      ],
    });
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    await expect(
      requests.approve(orgA, adminA, created.id),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    expect(stored?.status).toBe(OrganizationJoinRequestStatus.PENDING);
    await prisma.membership.deleteMany({
      where: { userId: { in: [fillerA, fillerB] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: [fillerA, fillerB] } } });
    await prisma.organizationJoinRequest.deleteMany({
      where: { organizationId: orgA },
    });
    await prisma.organizationDomain.deleteMany({
      where: { domain: domainName },
    });
  });

  async function verifiedJoinable() {
    const added = await claim(orgA, adminA);
    await prisma.organizationDomain.update({
      where: { id: added.id },
      data: {
        status: OrganizationDomainStatus.VERIFIED,
        verifiedAt: new Date(),
        joinEnabled: true,
      },
    });
    return added;
  }

  it('approves one of two concurrent reviews and creates one membership', async () => {
    await verifiedJoinable();
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    const results = await Promise.allSettled([
      requests.approve(orgA, adminA, created.id),
      requests.approve(orgA, adminA, created.id),
    ]);
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    expect(
      await prisma.membership.count({
        where: { userId: employee, organizationId: orgA },
      }),
    ).toBe(1);
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    expect(stored?.status).toBe(OrganizationJoinRequestStatus.APPROVED);
    const membership = await prisma.membership.findUnique({
      where: {
        userId_organizationId: { userId: employee, organizationId: orgA },
      },
    });
    expect(membership?.role).toBe(MembershipRole.MEMBER);
  });

  it('lets two overlapping verifies commit one version', async () => {
    const added = await claim(orgA, adminA);
    const lookup: DomainDnsLookup = {
      resolveTxt: async () => [added.challengeRecord],
    };
    const verifying = new OrganizationDomainsService(
      prisma as never,
      lookup,
      audit as never,
      rates as never,
    );
    const results = await Promise.allSettled([
      verifying.verify(orgA, adminA, added.id, '127.0.0.1'),
      verifying.verify(orgA, adminA, added.id, '127.0.0.1'),
    ]);
    expect(results.every((result) => result.status === 'fulfilled')).toBe(true);
    const stored = await prisma.organizationDomain.findUnique({
      where: { id: added.id },
    });
    expect(stored?.status).toBe(OrganizationDomainStatus.VERIFIED);
    expect(stored?.version).toBe(1);
    expect(stored?.joinEnabled).toBe(false);
  });

  it('discards a failed recheck that finishes after regenerate', async () => {
    const added = await verifiedJoinable();
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    const gate = new DeferredDns();
    const gated = new OrganizationDomainsService(
      prisma as never,
      gate,
      audit as never,
      rates as never,
    );
    const checking = gated.recheck(orgA, adminA, added.id);
    await gate.entered;
    const reissued = await domains.regenerate(orgA, adminA, added.id);
    gate.release([]);
    await expect(checking).rejects.toBeInstanceOf(ConflictException);
    const stored = await prisma.organizationDomain.findUnique({
      where: { id: added.id },
    });
    expect(stored?.status).toBe(OrganizationDomainStatus.PENDING);
    expect(stored?.joinEnabled).toBe(false);
    expect(stored?.challengeToken).toBe(
      reissued.challengeRecord.replace('promplex-verify=', ''),
    );
    const request = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    expect(request?.status).toBe(OrganizationJoinRequestStatus.CANCELLED);
    expect(request?.resolutionCode).toBe('domain_reissued');
    expect(
      await prisma.membership.count({
        where: { userId: employee, organizationId: orgA },
      }),
    ).toBe(0);
  });

  it('keeps approval and removal from both granting and cancelling membership', async () => {
    const added = await verifiedJoinable();
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    await Promise.allSettled([
      requests.approve(orgA, adminA, created.id),
      domains.remove(orgA, adminA, added.id),
    ]);
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    const memberships = await prisma.membership.count({
      where: { userId: employee, organizationId: orgA },
    });
    expect(
      await prisma.organizationDomain.findUnique({ where: { id: added.id } }),
    ).toBeNull();
    expect(stored?.status).not.toBe(OrganizationJoinRequestStatus.PENDING);
    if (stored?.status === OrganizationJoinRequestStatus.APPROVED) {
      expect(memberships).toBe(1);
    } else {
      expect(memberships).toBe(0);
      expect(stored?.resolutionCode).toBe('domain_removed');
    }
    expect(
      stored?.status === OrganizationJoinRequestStatus.APPROVED &&
        stored.resolutionCode === 'domain_removed',
    ).toBe(false);
  });

  it('keeps approval and challenge regeneration consistent', async () => {
    const added = await verifiedJoinable();
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    await Promise.allSettled([
      requests.approve(orgA, adminA, created.id),
      domains.regenerate(orgA, adminA, added.id),
    ]);
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    const domain = await prisma.organizationDomain.findUnique({
      where: { id: added.id },
    });
    const memberships = await prisma.membership.count({
      where: { userId: employee, organizationId: orgA },
    });
    expect(domain?.status).toBe(OrganizationDomainStatus.PENDING);
    expect(domain?.joinEnabled).toBe(false);
    if (memberships === 1) {
      expect(stored?.status).toBe(OrganizationJoinRequestStatus.APPROVED);
    } else {
      expect(memberships).toBe(0);
      expect(stored?.status).toBe(OrganizationJoinRequestStatus.CANCELLED);
      expect(stored?.resolutionCode).toBe('domain_reissued');
    }
  });

  it('keeps approval and a failed recheck consistent', async () => {
    const added = await verifiedJoinable();
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    const lookup: DomainDnsLookup = { resolveTxt: async () => [] };
    const checking = new OrganizationDomainsService(
      prisma as never,
      lookup,
      audit as never,
      rates as never,
    );
    await Promise.allSettled([
      requests.approve(orgA, adminA, created.id),
      checking.recheck(orgA, adminA, added.id),
    ]);
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    const domain = await prisma.organizationDomain.findUnique({
      where: { id: added.id },
    });
    const memberships = await prisma.membership.count({
      where: { userId: employee, organizationId: orgA },
    });
    expect(domain?.status).toBe(OrganizationDomainStatus.PENDING);
    expect(domain?.joinEnabled).toBe(false);
    if (memberships === 1) {
      expect(stored?.status).toBe(OrganizationJoinRequestStatus.APPROVED);
    } else {
      expect(stored?.status).toBe(OrganizationJoinRequestStatus.CANCELLED);
      expect(stored?.resolutionCode).toBe('domain_recheck_failed');
    }
  });

  it('keeps approval and disabling join consistent', async () => {
    const added = await verifiedJoinable();
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    await Promise.allSettled([
      requests.approve(orgA, adminA, created.id),
      domains.setJoinEnabled(orgA, adminA, added.id, false),
    ]);
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    const domain = await prisma.organizationDomain.findUnique({
      where: { id: added.id },
    });
    const memberships = await prisma.membership.count({
      where: { userId: employee, organizationId: orgA },
    });
    expect(domain?.joinEnabled).toBe(false);
    if (memberships === 1) {
      expect(stored?.status).toBe(OrganizationJoinRequestStatus.APPROVED);
    } else {
      expect(memberships).toBe(0);
      expect(stored?.status).toBe(OrganizationJoinRequestStatus.PENDING);
    }
  });

  it('cancels a request that arrives after removal snapshots pending users', async () => {
    const added = await verifiedJoinable();
    let releaseHold: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      releaseHold = resolve;
    });
    let sawSnapshot = false;
    let markEntered: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    const gated = prisma.$extends({
      query: {
        organizationJoinRequest: {
          async findMany({ args, query }) {
            const rows = await query(args);
            const where = args.where as { status?: string } | undefined;
            if (
              !sawSnapshot &&
              where?.status === OrganizationJoinRequestStatus.PENDING
            ) {
              sawSnapshot = true;
              markEntered();
              await hold;
            }
            return rows;
          },
        },
      },
    });
    const removing = new OrganizationDomainsService(
      gated as never,
      dns,
      audit as never,
      rates as never,
    );
    const removal = removing.remove(orgA, adminA, added.id);
    await entered;
    const created = await requests.create(auth(employee, employeeEmail), orgA);
    releaseHold();
    await removal;
    expect(
      await prisma.organizationDomain.findUnique({ where: { id: added.id } }),
    ).toBeNull();
    const stored = await prisma.organizationJoinRequest.findUnique({
      where: { id: created.id },
    });
    expect(stored?.status).toBe(OrganizationJoinRequestStatus.CANCELLED);
    expect(stored?.resolutionCode).toBe('domain_removed');
    expect(
      await prisma.organizationJoinRequest.count({
        where: {
          domainId: added.id,
          status: OrganizationJoinRequestStatus.PENDING,
        },
      }),
    ).toBe(0);
  });
});

class DeferredDns implements DomainDnsLookup {
  entered: Promise<void>;
  private resolveEntered!: () => void;
  private resolveRecords!: (records: string[]) => void;
  private readonly records: Promise<string[]>;

  constructor() {
    this.entered = new Promise<void>((resolve) => {
      this.resolveEntered = resolve;
    });
    this.records = new Promise<string[]>((resolve) => {
      this.resolveRecords = resolve;
    });
  }

  resolveTxt(): Promise<string[]> {
    this.resolveEntered();
    return this.records;
  }

  release(records: string[]) {
    this.resolveRecords(records);
  }
}
