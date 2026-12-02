import { UnauthorizedException } from '@nestjs/common';
import {
  MembershipRole,
  SessionAssurance,
  createPrismaClient,
} from '@contexual/database';
import type { PrismaClient } from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { hashRefreshToken } from '../auth/auth.utils';
import { CustomerMfaPolicyService } from '../customer-mfa/customer-mfa-policy.service';
import { loadTestDatabaseUrl } from '../test-database';
import { SessionsService } from './sessions.service';

const databaseUrl = loadTestDatabaseUrl();
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const future = new Date('2030-01-01T00:00:00.000Z');
const transactionOptions = { timeout: 20_000, maxWait: 5_000 };

describeWithDatabase('session step-up against PostgreSQL', () => {
  jest.setTimeout(30_000);
  const reader = createPrismaClient({ maxConnections: 1 });
  const holder = createPrismaClient({ maxConnections: 1 });
  const left = createPrismaClient({ maxConnections: 1 });
  const right = createPrismaClient({ maxConnections: 1 });
  const createdUsers: string[] = [];
  const createdOrgs: string[] = [];

  afterAll(async () => {
    await reader.user.deleteMany({ where: { id: { in: createdUsers } } });
    await reader.organization.deleteMany({
      where: { id: { in: createdOrgs } },
    });
    await Promise.all([
      reader.$disconnect(),
      holder.$disconnect(),
      left.$disconnect(),
      right.$disconnect(),
    ]);
  });

  it('does not let a stale password cookie revoke the pending challenge', async () => {
    const world = await seed();
    const stepUp = openSessions(left);
    const refresh = openSessions(right);
    await stepUp.service.beginMfaChallenge(
      authUser(world),
      world.passwordSecret,
      {} as never,
    );
    await expect(
      refresh.service.refresh(world.passwordSecret, {} as never),
    ).rejects.toThrow('MFA verification is required');

    const rows = await tokens(world.userId);
    const password = row(rows, world.passwordId);
    const pending = rows.find(
      (item) =>
        item.assurance === SessionAssurance.MFA_PENDING &&
        item.revokedAt === null,
    );
    expect(password.assurance).toBe(SessionAssurance.PASSWORD);
    expect(password.revokedAt).not.toBeNull();
    expect(password.replacedBySessionId).toBe(pending?.id);
    expect(pending?.userId).toBe(world.userId);
    expect(row(rows, world.otherId).revokedAt).toBeNull();
    expect(row(rows, world.otherId).assurance).toBe(
      SessionAssurance.MFA_VERIFIED,
    );
    expect(refresh.cookies.accessSets).toBe(0);
    expect(
      rows.filter((item) => item.assurance === SessionAssurance.MFA_VERIFIED),
    ).toHaveLength(1);
  });

  it('keeps other sessions when step-up races the password refresh', async () => {
    const world = await seed();
    const stepUp = openSessions(left);
    const refresh = openSessions(right);
    const pending = await whileRowLocked(world.passwordId, async () => {
      const stepPid = await backendPid(left);
      const refreshPid = await backendPid(right);
      const stepDone = stepUp.service.beginMfaChallenge(
        authUser(world),
        world.passwordSecret,
        {} as never,
      );
      const refreshDone = refresh.service.refresh(
        world.passwordSecret,
        {} as never,
      );
      await waitForLockOrSettled(reader, stepPid, stepDone);
      await waitForLockOrSettled(reader, refreshPid, refreshDone);
      return [stepDone, refreshDone] as const;
    });
    await Promise.allSettled(pending);

    const rows = await tokens(world.userId);
    const password = row(rows, world.passwordId);
    const livePending = rows.filter(
      (item) =>
        item.assurance === SessionAssurance.MFA_PENDING &&
        item.revokedAt === null,
    );
    expect(password.assurance).toBe(SessionAssurance.PASSWORD);
    expect(password.revokedAt).not.toBeNull();
    expect(livePending.length).toBeLessThanOrEqual(1);
    if (livePending.length === 1) {
      expect(password.replacedBySessionId).toBe(livePending[0]?.id);
    }
    expect(row(rows, world.otherId).revokedAt).toBeNull();
    expect(
      rows.filter(
        (item) =>
          item.assurance === SessionAssurance.MFA_VERIFIED &&
          item.id !== world.otherId,
      ),
    ).toHaveLength(0);
    expect(refresh.cookies.accessSets).toBe(0);
  });

  it('lets only one of two simultaneous step-ups create a pending challenge', async () => {
    const world = await seed();
    const first = openSessions(left);
    const second = openSessions(right);
    const pending = await whileRowLocked(world.passwordId, async () => {
      const firstPid = await backendPid(left);
      const secondPid = await backendPid(right);
      const firstDone = first.service.beginMfaChallenge(
        authUser(world),
        world.passwordSecret,
        {} as never,
      );
      const secondDone = second.service.beginMfaChallenge(
        authUser(world),
        world.passwordSecret,
        {} as never,
      );
      await waitForLockOrSettled(reader, firstPid, firstDone);
      await waitForLockOrSettled(reader, secondPid, secondDone);
      return [firstDone, secondDone] as const;
    });
    await Promise.allSettled(pending);

    const rows = await tokens(world.userId);
    const livePending = rows.filter(
      (item) =>
        item.assurance === SessionAssurance.MFA_PENDING &&
        item.revokedAt === null,
    );
    expect(livePending).toHaveLength(1);
    expect(row(rows, world.passwordId).replacedBySessionId).toBe(
      livePending[0]?.id,
    );
    expect(row(rows, world.passwordId).assurance).toBe(
      SessionAssurance.PASSWORD,
    );
    expect(row(rows, world.otherId).revokedAt).toBeNull();
  });

  it('still revokes other sessions when a logged-out refresh token is replayed', async () => {
    const world = await seed();
    const service = openSessions(left);
    await reader.refreshToken.update({
      where: { id: world.passwordId },
      data: { assurance: SessionAssurance.MFA_VERIFIED },
    });
    await service.service.logout(world.passwordSecret, {} as never);
    await expect(
      service.service.refresh(world.passwordSecret, {} as never),
    ).rejects.toThrow('Refresh token reuse detected');

    const rows = await tokens(world.userId);
    expect(row(rows, world.passwordId).replacedBySessionId).toBeNull();
    expect(row(rows, world.passwordId).revokedAt).not.toBeNull();
    expect(row(rows, world.otherId).revokedAt).not.toBeNull();
    expect(service.cookies.accessSets).toBe(0);
  });

  it('revokes the pending challenge when logout presents the replaced cookie', async () => {
    const world = await seed();
    const stepUp = openSessions(left);
    const logout = openSessions(right);
    const pending = await whileRowLocked(world.passwordId, async () => {
      const stepPid = await backendPid(left);
      const logoutPid = await backendPid(right);
      const stepDone = stepUp.service.beginMfaChallenge(
        authUser(world),
        world.passwordSecret,
        {} as never,
      );
      const logoutDone = logout.service.logout(
        world.passwordSecret,
        {} as never,
      );
      await waitForLockOrSettled(reader, stepPid, stepDone);
      await waitForLockOrSettled(reader, logoutPid, logoutDone);
      return [stepDone, logoutDone] as const;
    });
    await Promise.allSettled(pending);

    const rows = await tokens(world.userId);
    expect(
      rows.filter(
        (item) =>
          item.assurance === SessionAssurance.MFA_PENDING &&
          item.revokedAt === null,
      ),
    ).toHaveLength(0);
    expect(row(rows, world.passwordId).revokedAt).not.toBeNull();
    expect(row(rows, world.passwordId).assurance).toBe(
      SessionAssurance.PASSWORD,
    );
    expect(row(rows, world.otherId).revokedAt).toBeNull();
  });

  it('completes TOTP while a stale refresh is in flight without revoking the new session', async () => {
    const world = await seed();
    const stepUp = openSessions(left);
    const refresh = openSessions(right);
    await stepUp.service.beginMfaChallenge(
      authUser(world),
      world.passwordSecret,
      {} as never,
    );
    const pending = (await tokens(world.userId)).find(
      (item) => item.assurance === SessionAssurance.MFA_PENDING,
    );
    expect(pending).toBeDefined();
    const pendingId = pending?.id ?? '';

    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const holding = holder.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "RefreshToken" WHERE "id" = ${pendingId} FOR UPDATE
      `;
      entered();
      await released;
    }, transactionOptions);
    await ready;
    const completionPid = await backendPid(left);
    const completion = stepUp.service.completeVerifiedSession(
      authUser(world),
      pendingId,
      {} as never,
    );
    try {
      await waitForLockOrSettled(reader, completionPid, completion);
      await expect(
        refresh.service.refresh(world.passwordSecret, {} as never),
      ).rejects.toThrow('MFA verification is required');
      const during = await tokens(world.userId);
      expect(row(during, world.otherId).revokedAt).toBeNull();
      expect(row(during, pendingId).revokedAt).toBeNull();
      expect(refresh.cookies.accessSets).toBe(0);
    } finally {
      release();
      await holding;
    }
    const verifiedId = await completion;
    const rows = await tokens(world.userId);
    expect(row(rows, pendingId).revokedAt).not.toBeNull();
    expect(row(rows, verifiedId).assurance).toBe(SessionAssurance.MFA_VERIFIED);
    expect(row(rows, verifiedId).revokedAt).toBeNull();
    expect(row(rows, verifiedId).userId).toBe(world.userId);
    expect(row(rows, world.passwordId).assurance).toBe(
      SessionAssurance.PASSWORD,
    );
    expect(row(rows, world.passwordId).replacedBySessionId).toBe(pendingId);
    expect(row(rows, world.otherId).revokedAt).toBeNull();
  });

  it('does not turn an expired pending challenge into a verified session', async () => {
    const world = await seed();
    const pendingId = `expired-${stamp()}`;
    await reader.refreshToken.create({
      data: {
        id: pendingId,
        userId: world.userId,
        tokenHash: hashRefreshToken(`expired-${pendingId}`),
        assurance: SessionAssurance.MFA_PENDING,
        expiresAt: new Date('2000-01-01T00:00:00.000Z'),
      },
    });
    const service = openSessions(left);
    await expect(
      service.service.completeVerifiedSession(
        authUser(world),
        pendingId,
        {} as never,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    const stored = await reader.refreshToken.findUniqueOrThrow({
      where: { id: pendingId },
    });
    expect(stored.revokedAt).toBeNull();
    expect(stored.assurance).toBe(SessionAssurance.MFA_PENDING);
    expect(
      (await tokens(world.userId)).filter(
        (item) =>
          item.assurance === SessionAssurance.MFA_VERIFIED &&
          item.id !== world.otherId,
      ),
    ).toHaveLength(0);
  });

  it('leaves a different live session usable after the replaced cookie is presented', async () => {
    const world = await seed();
    const stepUp = openSessions(left);
    const refresh = openSessions(right);
    await stepUp.service.beginMfaChallenge(
      authUser(world),
      world.passwordSecret,
      {} as never,
    );
    await expect(
      refresh.service.refresh(world.passwordSecret, {} as never),
    ).rejects.toThrow('MFA verification is required');
    await refresh.service.refresh(world.otherSecret, {} as never);

    const rows = await tokens(world.userId);
    expect(row(rows, world.otherId).revokedAt).toBeNull();
    expect(row(rows, world.otherId).assurance).toBe(
      SessionAssurance.MFA_VERIFIED,
    );
    expect(refresh.cookies.accessSets).toBe(1);
    expect(
      rows.find((item) => item.assurance === SessionAssurance.MFA_PENDING)
        ?.revokedAt,
    ).toBeNull();
  });

  async function seed() {
    const id = stamp();
    const userId = trackUser(`user-${id}`);
    const organizationId = trackOrg(`org-${id}`);
    const passwordId = `pw-${id}`;
    const otherId = `ok-${id}`;
    const passwordSecret = `password-${id}`;
    const otherSecret = `verified-${id}`;
    await reader.user.create({
      data: {
        id: userId,
        email: `${userId}@step-up.test`,
        name: userId,
        passwordHash: 'hash',
      },
    });
    await reader.organization.create({
      data: {
        id: organizationId,
        name: organizationId,
        slug: organizationId,
        enforceMfa: true,
      },
    });
    await reader.membership.create({
      data: {
        userId,
        organizationId,
        role: MembershipRole.MEMBER,
      },
    });
    await reader.userMfa.create({
      data: {
        userId,
        totpSecretCiphertext: 'cipher',
        totpSecretIv: 'iv',
        totpConfirmedAt: new Date(),
      },
    });
    await reader.refreshToken.createMany({
      data: [
        {
          id: passwordId,
          userId,
          tokenHash: hashRefreshToken(passwordSecret),
          assurance: SessionAssurance.PASSWORD,
          expiresAt: future,
        },
        {
          id: otherId,
          userId,
          tokenHash: hashRefreshToken(otherSecret),
          assurance: SessionAssurance.MFA_VERIFIED,
          expiresAt: future,
        },
      ],
    });
    return {
      userId,
      organizationId,
      passwordId,
      otherId,
      passwordSecret,
      otherSecret,
    };
  }

  function trackUser(id: string) {
    createdUsers.push(id);
    return id;
  }

  function trackOrg(id: string) {
    createdOrgs.push(id);
    return id;
  }

  async function tokens(userId: string) {
    return reader.refreshToken.findMany({ where: { userId } });
  }

  async function whileRowLocked<T>(
    refreshId: string,
    body: () => Promise<T>,
  ): Promise<T> {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const holding = holder.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "RefreshToken" WHERE "id" = ${refreshId} FOR UPDATE
      `;
      entered();
      await released;
    }, transactionOptions);
    await ready;
    try {
      return await body();
    } finally {
      release();
      await holding;
    }
  }
});

function stamp() {
  return `${Date.now().toString(36)}${Math.random().toString(16).slice(2, 8)}`;
}

function row(
  rows: Array<{
    id: string;
    userId: string;
    assurance: SessionAssurance;
    revokedAt: Date | null;
    replacedBySessionId: string | null;
  }>,
  id: string,
) {
  const found = rows.find((item) => item.id === id);
  if (!found) throw new Error(`missing refresh row ${id}`);
  return found;
}

function authUser(world: {
  userId: string;
  organizationId: string;
  passwordId: string;
}): AuthUser {
  return {
    id: world.userId,
    email: `${world.userId}@step-up.test`,
    name: world.userId,
    emailVerifiedAt: new Date(),
    sessionVersion: 0,
    activeOrganizationId: world.organizationId,
    memberships: [],
    sessionId: world.passwordId,
  };
}

function cookieJar() {
  const jar = {
    accessSets: 0,
    pendingSets: 0,
    clears: 0,
    getRefreshTokenExpiry: () => future,
    pendingExpiresAt: () => new Date(Date.now() + 600_000),
    signAccessToken: () => 'access',
    signPendingToken: () => 'pending',
    setAuthCookies() {
      jar.accessSets += 1;
    },
    setAccessCookie() {
      jar.accessSets += 1;
    },
    setPendingCookie() {
      jar.pendingSets += 1;
    },
    clearAuthCookies() {
      jar.clears += 1;
    },
  };
  return jar;
}

function openSessions(client: PrismaClient) {
  const cookies = cookieJar();
  const service = new SessionsService(
    client as never,
    cookies as never,
    new CustomerMfaPolicyService(client as never),
  );
  return { service, cookies };
}

async function backendPid(client: PrismaClient) {
  const rows = await client.$queryRaw<Array<{ pid: number }>>`
    SELECT pg_backend_pid()::int AS pid
  `;
  return Number(rows[0]?.pid);
}

async function waitForLockOrSettled(
  observer: PrismaClient,
  pid: number,
  done: Promise<unknown>,
) {
  let settled = false;
  void done.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (settled) return;
    const rows = await observer.$queryRaw<Array<{ waiting: boolean | null }>>`
      SELECT (wait_event_type = 'Lock') AS waiting
      FROM pg_stat_activity
      WHERE pid = ${pid}
    `;
    if (rows[0]?.waiting === true) return;
  }
  throw new Error(`connection ${pid} did not wait on a lock`);
}
