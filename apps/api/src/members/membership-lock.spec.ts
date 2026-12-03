import { MembershipRole } from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { OnboardingService } from '../onboarding/onboarding.service';
import { MembersService } from './members.service';

describe('membership changes lock the user before the membership row', () => {
  const order: string[] = [];
  const tx = {
    $queryRaw: jest.fn((strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      order.push(sql.includes('Organization') ? 'lock-org' : 'lock-user');
      return Promise.resolve([]);
    }),
    organization: {
      findUnique: jest.fn(() => Promise.resolve({ enforceMfa: false })),
    },
    membership: {
      update: jest.fn(() => {
        order.push('membership-update');
        return Promise.resolve({});
      }),
      delete: jest.fn(() => {
        order.push('membership-delete');
        return Promise.resolve({});
      }),
      findFirst: jest.fn(() => Promise.resolve(null)),
    },
    user: {
      update: jest.fn(() => Promise.resolve({})),
      updateMany: jest.fn(() => Promise.resolve({ count: 1 })),
    },
  };
  const prisma = {
    membership: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: 'membership-1',
          role: MembershipRole.MEMBER,
          suspended: false,
        }),
      ),
      count: jest.fn(() => Promise.resolve(1)),
    },
    $transaction: jest.fn((callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    ),
  };
  const members = new MembersService(
    prisma as never,
    { record: jest.fn() } as never,
    { get: () => undefined } as never,
    {} as never,
  );
  const user = {
    id: 'user-1',
    email: 'ada@example.com',
    name: 'Ada',
    emailVerifiedAt: new Date(),
    sessionVersion: 1,
    activeOrganizationId: 'org-1',
    memberships: [
      {
        id: 'membership-admin',
        organizationId: 'org-1',
        role: MembershipRole.ADMIN,
        suspended: false,
      },
    ],
  } as AuthUser;
  const onboarding = new OnboardingService(
    prisma as never,
    {
      findByIdWithMembershipsOrThrow: jest.fn(() => Promise.resolve(user)),
    } as never,
    { refreshAccess: jest.fn() } as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    order.length = 0;
    jest.clearAllMocks();
  });

  it('locks before a role change, removal, suspension, leave, or admin transfer', async () => {
    await members.changeRole(
      'org-1',
      'admin-1',
      'user-2',
      MembershipRole.ADMIN,
    );
    expect(order).toEqual(['lock-user', 'membership-update']);

    order.length = 0;
    await members.removeMember('org-1', 'admin-1', 'user-2');
    expect(order[0]).toBe('lock-user');
    expect(order.indexOf('membership-delete')).toBeGreaterThan(0);
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'user-2', activeOrganizationId: 'org-1' },
      data: { activeOrganizationId: null },
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'user-2' },
      data: { sessionVersion: { increment: 1 } },
    });

    order.length = 0;
    await members.suspendMember('org-1', 'admin-1', 'user-2', true);
    expect(order[0]).toBe('lock-user');
    expect(order.indexOf('membership-update')).toBeGreaterThan(0);

    order.length = 0;
    await onboarding.leaveOrganization(user, {} as never);
    expect(order[0]).toBe('lock-user');
    expect(order.indexOf('membership-delete')).toBeGreaterThan(0);

    order.length = 0;
    await onboarding.transferAdmin(user, 'user-2', {} as never);
    expect(order.filter((step) => step === 'lock-user').length).toBe(2);
    expect(order.indexOf('lock-org')).toBeGreaterThan(1);
    expect(order.indexOf('membership-update')).toBeGreaterThan(
      order.indexOf('lock-org'),
    );
  });
});
