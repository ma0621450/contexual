import {
  MembershipRole,
  Prisma,
  createPrismaClient,
} from '@contexual/database';
import type { PrismaClient } from '@contexual/database';
import { lockUserRow } from '../database/lock-user';
import { loadTestDatabaseUrl } from '../test-database';
import {
  assertAdminDepartureAllowed,
  assertAdminTransferAllowed,
  assertAuthenticatorRemovalAllowed,
} from './organization-mfa-invariant';

const databaseUrl = loadTestDatabaseUrl();
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const transactionOptions = { timeout: 20_000, maxWait: 5_000 };

type Running = {
  pid: Promise<number>;
  done: Promise<void>;
};

describeWithDatabase('organization MFA invariant against PostgreSQL', () => {
  jest.setTimeout(30_000);
  const observer = createPrismaClient({ maxConnections: 1 });
  const holder = createPrismaClient({ maxConnections: 1 });
  const left = createPrismaClient({ maxConnections: 1 });
  const right = createPrismaClient({ maxConnections: 1 });
  const createdUsers: string[] = [];
  const createdOrgs: string[] = [];

  afterAll(async () => {
    await observer.user.deleteMany({ where: { id: { in: createdUsers } } });
    await observer.organization.deleteMany({
      where: { id: { in: createdOrgs } },
    });
    await Promise.all([
      observer.$disconnect(),
      holder.$disconnect(),
      left.$disconnect(),
      right.$disconnect(),
    ]);
  });

  it('keeps enforcement off for a newly created organization', async () => {
    const organizationId = trackOrg(`plain-${stamp()}`);
    await observer.organization.create({
      data: {
        id: organizationId,
        name: organizationId,
        slug: organizationId,
      },
    });
    const stored = await observer.organization.findUniqueOrThrow({
      where: { id: organizationId },
    });
    expect(stored.enforceMfa).toBe(false);
  });

  it('lets one of two concurrent authenticator disables succeed', async () => {
    const fixture = await seedPair(true);
    const results = await overlap(fixture.organizationId, [
      () => run(left, (tx) => clearAuthenticator(tx, fixture.leftId)),
      () => run(right, (tx) => clearAuthenticator(tx, fixture.rightId)),
    ]);
    expect(fulfilled(results)).toBe(1);
    expect(await eligible(fixture.organizationId)).toBe(1);
    expect(await enforced(fixture.organizationId)).toBe(true);
  });

  it('lets one of two concurrent administrator resets succeed', async () => {
    const fixture = await seedPair(true);
    const results = await overlap(fixture.organizationId, [
      () =>
        run(left, (tx) =>
          resetAuthenticator(
            tx,
            fixture.leftId,
            fixture.rightId,
            fixture.organizationId,
          ),
        ),
      () =>
        run(right, (tx) =>
          resetAuthenticator(
            tx,
            fixture.rightId,
            fixture.leftId,
            fixture.organizationId,
          ),
        ),
    ]);
    expect(fulfilled(results)).toBe(1);
    expect(await eligible(fixture.organizationId)).toBe(1);
    expect(await enforced(fixture.organizationId)).toBe(true);
  });

  it('keeps an eligible administrator when disable races a downgrade', async () => {
    const fixture = await seedPair(true);
    const membershipId = await membershipOf(
      fixture.rightId,
      fixture.organizationId,
    );
    const results = await overlap(fixture.organizationId, [
      () => run(left, (tx) => clearAuthenticator(tx, fixture.leftId)),
      () =>
        run(right, async (tx) => {
          await lockUserRow(tx, fixture.rightId);
          await assertAdminDepartureAllowed(
            tx,
            fixture.organizationId,
            fixture.rightId,
          );
          await tx.membership.update({
            where: { id: membershipId },
            data: { role: MembershipRole.MEMBER },
          });
        }),
    ]);
    expect(fulfilled(results)).toBe(1);
    expect(await eligible(fixture.organizationId)).toBe(1);
    expect(await enforced(fixture.organizationId)).toBe(true);
  });

  it('keeps an eligible administrator when disable races a suspension', async () => {
    const fixture = await seedPair(true);
    const membershipId = await membershipOf(
      fixture.rightId,
      fixture.organizationId,
    );
    const results = await overlap(fixture.organizationId, [
      () => run(left, (tx) => clearAuthenticator(tx, fixture.leftId)),
      () =>
        run(right, async (tx) => {
          await lockUserRow(tx, fixture.rightId);
          await assertAdminDepartureAllowed(
            tx,
            fixture.organizationId,
            fixture.rightId,
          );
          await tx.membership.update({
            where: { id: membershipId },
            data: { suspended: true },
          });
        }),
    ]);
    expect(fulfilled(results)).toBe(1);
    expect(await eligible(fixture.organizationId)).toBe(1);
    expect(await enforced(fixture.organizationId)).toBe(true);
  });

  it('keeps an eligible administrator when reset races removal', async () => {
    const fixture = await seedPair(true);
    const membershipId = await membershipOf(
      fixture.rightId,
      fixture.organizationId,
    );
    const results = await overlap(fixture.organizationId, [
      () =>
        run(left, (tx) =>
          resetAuthenticator(
            tx,
            fixture.leftId,
            fixture.rightId,
            fixture.organizationId,
          ),
        ),
      () =>
        run(right, async (tx) => {
          await lockUserRow(tx, fixture.rightId);
          await assertAdminDepartureAllowed(
            tx,
            fixture.organizationId,
            fixture.rightId,
          );
          await tx.membership.delete({ where: { id: membershipId } });
        }),
    ]);
    expect(fulfilled(results)).toBe(1);
    expect(await eligible(fixture.organizationId)).toBe(1);
    expect(await enforced(fixture.organizationId)).toBe(true);
  });

  it('keeps an eligible administrator when transfer races disable', async () => {
    const fixture = await seedPair(true);
    const incomingId = trackUser(`in-${stamp()}`);
    await observer.user.create({
      data: {
        id: incomingId,
        email: `${incomingId}@mfa-invariant.test`,
        name: incomingId,
        passwordHash: 'hash',
      },
    });
    await observer.membership.create({
      data: {
        userId: incomingId,
        organizationId: fixture.organizationId,
        role: MembershipRole.MEMBER,
      },
    });
    const incomingMembership = await membershipOf(
      incomingId,
      fixture.organizationId,
    );
    const sourceMembership = await membershipOf(
      fixture.leftId,
      fixture.organizationId,
    );
    const results = await overlap(fixture.organizationId, [
      () =>
        run(left, async (tx) => {
          for (const userId of [fixture.leftId, incomingId].sort()) {
            await lockUserRow(tx, userId);
          }
          await assertAdminTransferAllowed(
            tx,
            fixture.organizationId,
            fixture.leftId,
            incomingId,
          );
          await tx.membership.update({
            where: { id: incomingMembership },
            data: { role: MembershipRole.ADMIN },
          });
          await tx.membership.update({
            where: { id: sourceMembership },
            data: { role: MembershipRole.MEMBER },
          });
        }),
      () => run(right, (tx) => clearAuthenticator(tx, fixture.rightId)),
    ]);
    expect(fulfilled(results)).toBe(1);
    expect(await eligible(fixture.organizationId)).toBe(1);
    expect(await enforced(fixture.organizationId)).toBe(true);
  });

  it('locks organizations in id order', async () => {
    const id = stamp();
    const firstOrg = trackOrg(`a${id}`);
    const secondOrg = trackOrg(`b${id}`);
    const sharedId = trackUser(`shared-${id}`);
    const spareA = trackUser(`sparea-${id}`);
    const spareB = trackUser(`spareb-${id}`);
    for (const organizationId of [firstOrg, secondOrg]) {
      await observer.organization.create({
        data: {
          id: organizationId,
          name: organizationId,
          slug: organizationId,
          enforceMfa: true,
        },
      });
    }
    for (const userId of [sharedId, spareA, spareB]) {
      await observer.user.create({
        data: {
          id: userId,
          email: `${userId}@mfa-invariant.test`,
          name: userId,
          passwordHash: 'hash',
        },
      });
      await observer.userMfa.create({
        data: {
          userId,
          totpSecretCiphertext: 'cipher',
          totpSecretIv: 'iv',
          totpConfirmedAt: new Date(),
        },
      });
    }
    await observer.membership.createMany({
      data: [
        {
          userId: sharedId,
          organizationId: firstOrg,
          role: MembershipRole.ADMIN,
        },
        {
          userId: sharedId,
          organizationId: secondOrg,
          role: MembershipRole.ADMIN,
        },
        {
          userId: spareA,
          organizationId: firstOrg,
          role: MembershipRole.ADMIN,
        },
        {
          userId: spareB,
          organizationId: secondOrg,
          role: MembershipRole.ADMIN,
        },
      ],
    });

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
          SELECT "id" FROM "Organization" WHERE "id" = ${secondOrg} FOR UPDATE
        `;
      entered();
      await released;
    }, transactionOptions);
    const operation = run(left, (tx) => clearAuthenticator(tx, sharedId));
    try {
      await ready;
      await waitForLockOrSettled(observer, await operation.pid, operation.done);
      expect(await rowLockIsHeld(right, firstOrg)).toBe(true);
    } finally {
      release();
      await holding;
    }
    await operation.done;
    expect(await eligible(firstOrg)).toBe(1);
    expect(await eligible(secondOrg)).toBe(1);
    expect(await enforced(firstOrg)).toBe(true);
    expect(await enforced(secondOrg)).toBe(true);
  });

  it('does not block an operation on a different organization', async () => {
    const firstOrg = await seedPair(true);
    const secondOrg = await seedPair(true);
    await right.$executeRaw`
        SELECT set_config('lock_timeout', '2000', false)
      `;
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
          SELECT "id" FROM "Organization"
          WHERE "id" = ${firstOrg.organizationId} FOR UPDATE
        `;
      entered();
      await released;
    }, transactionOptions);
    try {
      await ready;
      await run(right, (tx) => clearAuthenticator(tx, secondOrg.leftId)).done;
      expect(await eligible(secondOrg.organizationId)).toBe(1);
      expect(await eligible(firstOrg.organizationId)).toBe(2);
      const blocked = run(left, (tx) =>
        clearAuthenticator(tx, firstOrg.leftId),
      );
      await waitForLockOrSettled(observer, await blocked.pid, blocked.done);
      release();
      await holding;
      await blocked.done;
    } finally {
      release();
      await holding.catch(() => undefined);
      await right.$executeRaw`
          SELECT set_config('lock_timeout', '0', false)
        `;
    }
    expect(await eligible(firstOrg.organizationId)).toBe(1);
    expect(await eligible(secondOrg.organizationId)).toBe(1);
    expect(await enforced(firstOrg.organizationId)).toBe(true);
    expect(await enforced(secondOrg.organizationId)).toBe(true);
  });

  it('allows a disable while another eligible administrator remains', async () => {
    const fixture = await seedPair(true);
    await run(left, (tx) => clearAuthenticator(tx, fixture.leftId)).done;
    expect(await eligible(fixture.organizationId)).toBe(1);
    const remaining = await observer.userMfa.findUnique({
      where: { userId: fixture.rightId },
    });
    expect(remaining?.totpConfirmedAt).not.toBeNull();
    expect(await enforced(fixture.organizationId)).toBe(true);
  });

  function trackUser(id: string) {
    createdUsers.push(id);
    return id;
  }

  function trackOrg(id: string) {
    createdOrgs.push(id);
    return id;
  }

  async function seedPair(enforce: boolean) {
    const id = stamp();
    const organizationId = trackOrg(`org-${id}`);
    const leftId = trackUser(`left-${id}`);
    const rightId = trackUser(`right-${id}`);
    await observer.organization.create({
      data: {
        id: organizationId,
        name: organizationId,
        slug: organizationId,
        enforceMfa: enforce,
      },
    });
    for (const userId of [leftId, rightId]) {
      await observer.user.create({
        data: {
          id: userId,
          email: `${userId}@mfa-invariant.test`,
          name: userId,
          passwordHash: 'hash',
        },
      });
      await observer.membership.create({
        data: {
          userId,
          organizationId,
          role: MembershipRole.ADMIN,
        },
      });
      await observer.userMfa.create({
        data: {
          userId,
          totpSecretCiphertext: 'cipher',
          totpSecretIv: 'iv',
          totpConfirmedAt: new Date(),
        },
      });
    }
    return { organizationId, leftId, rightId };
  }

  async function overlap(organizationId: string, starts: Array<() => Running>) {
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
          SELECT "id" FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE
        `;
      entered();
      await released;
    }, transactionOptions);
    await ready;
    const tasks = starts.map((start) => start());
    try {
      for (const task of tasks) {
        await waitForLockOrSettled(observer, await task.pid, task.done);
      }
    } finally {
      release();
      await holding;
    }
    return Promise.allSettled(tasks.map((task) => task.done));
  }

  function run(
    client: PrismaClient,
    body: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Running {
    let publish!: (pid: number) => void;
    const pid = new Promise<number>((resolve) => {
      publish = resolve;
    });
    const done = client.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ pid: number }>>`
          SELECT pg_backend_pid()::int AS pid
        `;
      publish(Number(rows[0]?.pid));
      await body(tx);
    }, transactionOptions);
    return { pid, done };
  }

  async function membershipOf(userId: string, organizationId: string) {
    const membership = await observer.membership.findUniqueOrThrow({
      where: { userId_organizationId: { userId, organizationId } },
    });
    return membership.id;
  }

  async function eligible(organizationId: string) {
    return observer.membership.count({
      where: {
        organizationId,
        role: MembershipRole.ADMIN,
        suspended: false,
        user: { mfa: { totpConfirmedAt: { not: null } } },
      },
    });
  }

  async function enforced(organizationId: string) {
    const organization = await observer.organization.findUniqueOrThrow({
      where: { id: organizationId },
      select: { enforceMfa: true },
    });
    return organization.enforceMfa;
  }
});

function stamp() {
  return `${Date.now().toString(36)}${Math.random().toString(16).slice(2, 8)}`;
}

function fulfilled(results: PromiseSettledResult<void>[]) {
  return results.filter((result) => result.status === 'fulfilled').length;
}

async function clearAuthenticator(
  tx: Prisma.TransactionClient,
  userId: string,
) {
  await lockUserRow(tx, userId);
  await assertAuthenticatorRemovalAllowed(tx, userId);
  await tx.userMfa.deleteMany({ where: { userId } });
}

async function resetAuthenticator(
  tx: Prisma.TransactionClient,
  targetId: string,
  actorId: string,
  organizationId: string,
) {
  for (const userId of [targetId, actorId].sort()) {
    await lockUserRow(tx, userId);
  }
  await tx.$queryRaw`
    SELECT "id" FROM "Membership" WHERE "userId" = ${targetId} FOR UPDATE
  `;
  await tx.$queryRaw`
    SELECT "id" FROM "Membership"
    WHERE "userId" = ${actorId} AND "organizationId" = ${organizationId}
    FOR UPDATE
  `;
  await assertAuthenticatorRemovalAllowed(tx, targetId);
  await tx.userMfa.deleteMany({ where: { userId: targetId } });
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

class ProbeRollback extends Error {}

async function rowLockIsHeld(client: PrismaClient, organizationId: string) {
  try {
    await client.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "Organization"
        WHERE "id" = ${organizationId} FOR UPDATE NOWAIT
      `;
      throw new ProbeRollback();
    });
    return false;
  } catch (error) {
    if (error instanceof ProbeRollback) return false;
    if (lockNotAvailable(error)) return true;
    throw error;
  }
}

function lockNotAvailable(error: unknown) {
  if (!(error instanceof Error)) return false;
  const code = metaCode(error);
  return (
    code === '55P03' ||
    error.message.includes('55P03') ||
    error.message.toLowerCase().includes('could not obtain lock')
  );
}

function metaCode(error: object): string | undefined {
  if (!('meta' in error)) return undefined;
  const meta = error.meta;
  if (typeof meta !== 'object' || meta === null || !('code' in meta)) {
    return undefined;
  }
  return typeof meta.code === 'string' ? meta.code : undefined;
}
