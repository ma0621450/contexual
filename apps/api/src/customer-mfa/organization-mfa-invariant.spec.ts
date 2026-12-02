import { ConflictException } from '@nestjs/common';
import { MembershipRole } from '@contexual/database';
import {
  assertAdminDepartureAllowed,
  assertAdminTransferAllowed,
  assertAuthenticatorRemovalAllowed,
} from './organization-mfa-invariant';

type Member = { role: MembershipRole; suspended: boolean };

type OrgState = {
  enforce: boolean;
  members: Record<string, Member>;
};

function harness(
  initial: Record<string, OrgState>,
  mfa: Record<string, boolean>,
) {
  const state = {
    orgs: initial,
    mfa: { ...mfa },
    locks: [] as string[],
  };
  let queue = Promise.resolve();

  const tx = {
    $queryRaw: jest.fn((_query: TemplateStringsArray, id: string) => {
      state.locks.push(id);
      return Promise.resolve([]);
    }),
    organization: {
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
        Promise.resolve({ enforceMfa: state.orgs[where.id]?.enforce ?? false }),
      ),
    },
    userMfa: {
      findUnique: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(
          state.mfa[where.userId] ? { totpConfirmedAt: new Date() } : null,
        ),
      ),
    },
    membership: {
      findMany: jest.fn(
        ({
          where,
        }: {
          where: { userId: string; role: MembershipRole; suspended: boolean };
        }) => {
          const rows = Object.entries(state.orgs).flatMap(([orgId, org]) => {
            const member = org.members[where.userId];
            if (!member || member.role !== where.role) return [];
            if (member.suspended !== where.suspended) return [];
            return [{ organizationId: orgId }];
          });
          return Promise.resolve(rows);
        },
      ),
      count: jest.fn(
        ({
          where,
        }: {
          where: {
            organizationId: string;
            userId: { notIn: string[] };
          };
        }) => {
          const org = state.orgs[where.organizationId];
          const count = Object.entries(org?.members ?? {}).filter(
            ([userId, member]) =>
              !where.userId.notIn.includes(userId) &&
              member.role === MembershipRole.ADMIN &&
              !member.suspended &&
              state.mfa[userId] === true,
          ).length;
          return Promise.resolve(count);
        },
      ),
    },
  };

  function run(work: () => Promise<void>) {
    const result = queue.then(work);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function eligible(orgId: string) {
    return Object.entries(state.orgs[orgId].members).filter(
      ([userId, member]) =>
        member.role === MembershipRole.ADMIN &&
        !member.suspended &&
        state.mfa[userId] === true,
    ).length;
  }

  return { state, tx, run, eligible };
}

function admin(): Member {
  return { role: MembershipRole.ADMIN, suspended: false };
}

function member(): Member {
  return { role: MembershipRole.MEMBER, suspended: false };
}

describe('organization MFA administrator invariant', () => {
  it('locks every affected organization in id order', async () => {
    const { tx, state } = harness(
      {
        'org-b': {
          enforce: true,
          members: { 'user-a': admin(), 'user-b': admin() },
        },
        'org-a': {
          enforce: true,
          members: { 'user-a': admin(), 'user-c': admin() },
        },
      },
      { 'user-a': true, 'user-b': true, 'user-c': true },
    );

    await assertAuthenticatorRemovalAllowed(tx as never, 'user-a');

    expect(state.locks).toEqual(['org-a', 'org-b']);
    expect(state.orgs['org-a'].enforce).toBe(true);
  });

  it('lets one of two concurrent authenticator removals succeed', async () => {
    const { state, tx, run, eligible } = harness(
      { 'org-1': { enforce: true, members: { a: admin(), b: admin() } } },
      { a: true, b: true },
    );

    async function remove(userId: 'a' | 'b') {
      await assertAuthenticatorRemovalAllowed(tx as never, userId);
      state.mfa[userId] = false;
    }

    const results = await Promise.allSettled([
      run(() => remove('a')),
      run(() => remove('b')),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    expect(eligible('org-1')).toBe(1);
    expect(state.orgs['org-1'].enforce).toBe(true);
  });

  it('lets one of two concurrent administrator resets succeed', async () => {
    const { state, tx, run, eligible } = harness(
      { 'org-1': { enforce: true, members: { a: admin(), b: admin() } } },
      { a: true, b: true },
    );

    async function reset(userId: 'a' | 'b') {
      await assertAuthenticatorRemovalAllowed(tx as never, userId);
      state.mfa[userId] = false;
    }

    const results = await Promise.allSettled([
      run(() => reset('a')),
      run(() => reset('b')),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    expect(eligible('org-1')).toBe(1);
    expect(state.orgs['org-1'].enforce).toBe(true);
  });

  it('keeps an eligible administrator when disable races a downgrade', async () => {
    const { state, tx, run, eligible } = harness(
      { 'org-1': { enforce: true, members: { a: admin(), b: admin() } } },
      { a: true, b: true },
    );
    const results = await Promise.allSettled([
      run(async () => {
        await assertAuthenticatorRemovalAllowed(tx as never, 'a');
        state.mfa.a = false;
      }),
      run(async () => {
        await assertAdminDepartureAllowed(tx as never, 'org-1', 'b');
        state.orgs['org-1'].members.b = member();
      }),
    ]);

    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    expect(eligible('org-1')).toBe(1);
    expect(state.orgs['org-1'].enforce).toBe(true);
  });

  it('keeps an eligible administrator when disable races a suspension', async () => {
    const { state, tx, run, eligible } = harness(
      { 'org-1': { enforce: true, members: { a: admin(), b: admin() } } },
      { a: true, b: true },
    );
    const results = await Promise.allSettled([
      run(async () => {
        await assertAuthenticatorRemovalAllowed(tx as never, 'a');
        state.mfa.a = false;
      }),
      run(async () => {
        await assertAdminDepartureAllowed(tx as never, 'org-1', 'b');
        state.orgs['org-1'].members.b.suspended = true;
      }),
    ]);

    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    expect(eligible('org-1')).toBe(1);
  });

  it('rejects a transfer and a reset that would both remove the last eligible administrator', async () => {
    const { state, tx, run, eligible } = harness(
      {
        'org-1': {
          enforce: true,
          members: { a: admin(), c: member() },
        },
      },
      { a: true, c: false },
    );
    const results = await Promise.allSettled([
      run(async () => {
        await assertAdminTransferAllowed(tx as never, 'org-1', 'a', 'c');
        state.orgs['org-1'].members.a = member();
        state.orgs['org-1'].members.c = admin();
      }),
      run(async () => {
        await assertAuthenticatorRemovalAllowed(tx as never, 'a');
        state.mfa.a = false;
      }),
    ]);

    expect(results.every((result) => result.status === 'rejected')).toBe(true);
    expect(state.orgs['org-1'].members.a.role).toBe(MembershipRole.ADMIN);
    expect(state.mfa.a).toBe(true);
    expect(eligible('org-1')).toBe(1);
    expect(state.orgs['org-1'].enforce).toBe(true);
  });

  it('allows removal while another eligible administrator remains', async () => {
    const { state, tx, eligible } = harness(
      { 'org-1': { enforce: true, members: { a: admin(), b: admin() } } },
      { a: true, b: true },
    );

    await assertAuthenticatorRemovalAllowed(tx as never, 'a');
    state.mfa.a = false;

    expect(eligible('org-1')).toBe(1);
  });

  it('allows a transfer to an administrator who already has an authenticator', async () => {
    const { state, tx, eligible } = harness(
      {
        'org-1': { enforce: true, members: { a: admin(), c: member() } },
      },
      { a: true, c: true },
    );

    await assertAdminTransferAllowed(tx as never, 'org-1', 'a', 'c');
    state.orgs['org-1'].members.a = member();
    state.orgs['org-1'].members.c = admin();

    expect(eligible('org-1')).toBe(1);
  });

  it('reports an already invalid workspace without changing enforcement', async () => {
    const { state, tx } = harness(
      { 'org-1': { enforce: true, members: { a: admin() } } },
      { a: false },
    );

    await expect(
      assertAdminDepartureAllowed(tx as never, 'org-1', 'a'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(state.orgs['org-1'].enforce).toBe(true);
    expect(state.orgs['org-1'].members.a.role).toBe(MembershipRole.ADMIN);
  });
});
