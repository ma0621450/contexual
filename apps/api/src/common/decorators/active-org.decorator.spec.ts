import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { MembershipRole } from '@contexual/database';
import type { AuthUser } from '../../auth/auth.types';
import { requireActiveOrganizationId } from './active-org.decorator';

function user(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'user-1',
    email: 'person@company.com',
    name: 'Person',
    emailVerifiedAt: new Date(),
    sessionVersion: 1,
    activeOrganizationId: null,
    memberships: [],
    ...overrides,
  };
}

describe('requireActiveOrganizationId', () => {
  it('blocks a pending or rejected user who has no active organization', () => {
    expect(() => requireActiveOrganizationId(user())).toThrow(
      BadRequestException,
    );
    expect(() => requireActiveOrganizationId(user())).toThrow(
      'No active organization selected',
    );
    expect(() => requireActiveOrganizationId(undefined)).toThrow(
      BadRequestException,
    );
  });

  it('blocks a removed member whose selected organization is no longer theirs', () => {
    expect(() =>
      requireActiveOrganizationId(
        user({
          activeOrganizationId: 'org-removed',
          memberships: [],
        }),
      ),
    ).toThrow('You do not have active access to this organization');
  });

  it('blocks an organization id that has no unsuspended membership', () => {
    expect(() =>
      requireActiveOrganizationId(
        user({
          activeOrganizationId: 'org-1',
          memberships: [
            {
              id: 'mem-1',
              organizationId: 'org-1',
              role: MembershipRole.MEMBER,
              suspended: true,
            },
          ],
        }),
      ),
    ).toThrow(ForbiddenException);
  });

  it('allows an unsuspended member of the selected organization', () => {
    expect(
      requireActiveOrganizationId(
        user({
          activeOrganizationId: 'org-1',
          memberships: [
            {
              id: 'mem-1',
              organizationId: 'org-1',
              role: MembershipRole.MEMBER,
              suspended: false,
            },
          ],
        }),
      ),
    ).toBe('org-1');
  });
});
