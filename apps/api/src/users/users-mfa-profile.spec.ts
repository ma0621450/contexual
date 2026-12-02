import { MembershipRole } from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { UsersService } from './users.service';

describe('account MFA status', () => {
  const user: AuthUser = {
    id: 'user-1',
    email: 'ada@example.com',
    name: 'Ada',
    emailVerifiedAt: new Date(),
    sessionVersion: 1,
    activeOrganizationId: 'org-1',
    memberships: [
      {
        id: 'm-1',
        organizationId: 'org-1',
        role: MembershipRole.MEMBER,
        suspended: false,
      },
    ],
  };

  function service(account: {
    hasChosenPassword: boolean;
    googleSub: string | null;
    confirmed: boolean;
  }) {
    const prisma = {
      userMfa: {
        findUnique: jest.fn(() =>
          Promise.resolve(
            account.confirmed ? { totpConfirmedAt: new Date() } : null,
          ),
        ),
      },
      user: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            hasChosenPassword: account.hasChosenPassword,
            googleSub: account.googleSub,
          }),
        ),
      },
    };
    return new UsersService(prisma as never);
  }

  it('reports an enrolled password account and an unenrolled Google-only account', async () => {
    const enrolled = await service({
      hasChosenPassword: true,
      googleSub: 'google-sub',
      confirmed: true,
    }).toProfile(user);
    expect(enrolled.authenticatorConfirmed).toBe(true);
    expect(enrolled.hasChosenPassword).toBe(true);
    expect(enrolled.mfaReauthentication).toBe('password');

    const unenrolled = await service({
      hasChosenPassword: false,
      googleSub: 'google-sub',
      confirmed: false,
    }).toProfile(user);
    expect(unenrolled.authenticatorConfirmed).toBe(false);
    expect(unenrolled.hasChosenPassword).toBe(false);
    expect(unenrolled.mfaReauthentication).toBe('google');
  });
});
