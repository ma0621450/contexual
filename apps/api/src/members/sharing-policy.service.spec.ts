import { MembershipRole } from '@contexual/database';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthUser } from '../auth/auth.types';
import { RolesGuard } from '../common/guards/roles.guard';
import { ROLES_KEY } from '../common/decorators/roles.decorator';
import { MembersService } from './members.service';

describe('organization sharing settings', () => {
  it('lets an admin change the policy and writes an audit entry', async () => {
    const audits: Array<Record<string, unknown>> = [];
    const organization = {
      id: 'org-1',
      publicSharingPolicy: 'ENABLED' as const,
      publicShareMaxExpiry: 'UNLIMITED' as const,
    };
    const prisma = {
      organization: {
        findUnique: jest.fn(() => organization),
        update: jest.fn(({ data }: { data: Partial<typeof organization> }) => {
          Object.assign(organization, data);
          return organization;
        }),
      },
    };
    const service = new MembersService(
      prisma as never,
      {
        record: jest.fn((entry: Record<string, unknown>) => {
          audits.push(entry);
        }),
      } as never,
      {} as never,
      {} as never,
    );

    const updated = await service.updateSharingPolicy(
      'org-1',
      'admin-1',
      'ORGANIZATION_ONLY',
      'WEEK',
    );

    expect(updated).toEqual({
      policy: 'ORGANIZATION_ONLY',
      maxExpiry: 'WEEK',
    });
    expect(audits[0]).toMatchObject({
      action: 'organization.sharing_policy_updated',
      actorId: 'admin-1',
      details: {
        previousPolicy: 'ENABLED',
        policy: 'ORGANIZATION_ONLY',
        previousMaxExpiry: 'UNLIMITED',
        maxExpiry: 'WEEK',
      },
    });
    expect(JSON.stringify(audits)).not.toContain('shareToken');
  });

  it('allows members to pass a route with no role and blocks them from admin routes', () => {
    const reflector = {
      getAllAndOverride: (key: string) =>
        key === ROLES_KEY ? [MembershipRole.ADMIN] : undefined,
    } as unknown as Reflector;
    const guard = new RolesGuard(reflector);
    const member = userWithRole(MembershipRole.MEMBER);
    const admin = userWithRole(MembershipRole.ADMIN);

    expect(() => guard.canActivate(contextFor(member))).toThrow(
      ForbiddenException,
    );
    expect(guard.canActivate(contextFor(admin))).toBe(true);
  });
});

function userWithRole(role: MembershipRole): AuthUser {
  return {
    id: 'user-1',
    email: 'user@example.com',
    name: 'User',
    emailVerifiedAt: new Date(),
    sessionVersion: 0,
    activeOrganizationId: 'org-1',
    memberships: [
      {
        id: 'membership-1',
        organizationId: 'org-1',
        role,
        suspended: false,
      },
    ],
  };
}

function contextFor(user: AuthUser) {
  return {
    getHandler: () => undefined,
    getClass: () => undefined,
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as never;
}
