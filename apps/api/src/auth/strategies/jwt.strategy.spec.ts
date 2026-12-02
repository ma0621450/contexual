import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MFA_PENDING_PURPOSE } from '../auth.types';
import { JwtStrategy } from './jwt.strategy';
import type { AuthUser } from '../auth.types';

describe('JwtStrategy customer MFA', () => {
  const user: AuthUser = {
    id: 'user-1',
    email: 'member@example.com',
    name: 'Member',
    emailVerifiedAt: new Date(),
    sessionVersion: 4,
    activeOrganizationId: 'org-1',
    memberships: [],
  };
  const users = {
    findByIdWithMemberships: jest.fn(() => user),
  };
  const prisma = { impersonationGrant: { findUnique: jest.fn() } };
  const mfaPolicy = { assertCurrentSession: jest.fn() };
  const strategy = new JwtStrategy(
    { getOrThrow: () => 'test-secret' } as ConfigService,
    users as never,
    prisma as never,
    mfaPolicy as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('accepts an existing session while policy does not require MFA', async () => {
    mfaPolicy.assertCurrentSession.mockResolvedValue(undefined);

    await expect(
      strategy.validate({
        sub: user.id,
        email: user.email,
        emailVerified: true,
        hasMembership: true,
        sessionVersion: user.sessionVersion,
      }),
    ).resolves.toMatchObject({ id: user.id, sessionId: undefined });
  });

  it('rejects an MFA pending credential on normal customer routes', async () => {
    await expect(
      strategy.validate({
        sub: user.id,
        email: user.email,
        emailVerified: true,
        hasMembership: true,
        sessionVersion: user.sessionVersion,
        sessionId: 'pending-1',
        purpose: MFA_PENDING_PURPOSE,
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(mfaPolicy.assertCurrentSession).not.toHaveBeenCalled();
  });

  it('rejects the access token when the bound session fails the MFA check', async () => {
    mfaPolicy.assertCurrentSession.mockRejectedValue(
      new UnauthorizedException('MFA verification is required'),
    );

    await expect(
      strategy.validate({
        sub: user.id,
        email: user.email,
        emailVerified: true,
        hasMembership: true,
        sessionVersion: user.sessionVersion,
        sessionId: 'session-1',
      }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('does not apply the customer MFA check to staff impersonation', async () => {
    prisma.impersonationGrant.findUnique.mockResolvedValue({
      targetUserId: user.id,
      targetOrganizationId: 'org-1',
      endedAt: null,
      endsAt: new Date(Date.now() + 60_000),
    });

    await expect(
      strategy.validate({
        sub: user.id,
        email: user.email,
        emailVerified: true,
        hasMembership: true,
        sessionVersion: user.sessionVersion,
        impersonation: {
          grantId: 'grant-1',
          platformAdminId: 'admin-1',
          organizationId: 'org-1',
        },
      }),
    ).resolves.toMatchObject({
      impersonation: { grantId: 'grant-1' },
    });
    expect(mfaPolicy.assertCurrentSession).not.toHaveBeenCalled();
  });
});
