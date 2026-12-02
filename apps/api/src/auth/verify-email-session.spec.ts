import { SessionAssurance } from '@contexual/database';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';
import { SessionsService } from '../sessions/sessions.service';

describe('AuthService.verifyEmail session assurance', () => {
  const requestUser: AuthUser = {
    id: 'user-1',
    email: 'member@example.com',
    name: 'Member',
    emailVerifiedAt: null,
    sessionVersion: 2,
    activeOrganizationId: 'org-1',
    memberships: [],
    sessionId: 'verified-1',
  };
  const verifiedUser: AuthUser = {
    ...requestUser,
    emailVerifiedAt: new Date('2026-11-30T00:00:00.000Z'),
    sessionId: undefined,
  };
  const prisma = {
    refreshToken: {
      create: jest.fn(),
      findUnique: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const cookies = {
    getRefreshTokenExpiry: jest.fn(() => new Date('2030-01-01T00:00:00.000Z')),
    pendingExpiresAt: jest.fn(() => new Date('2030-01-01T00:10:00.000Z')),
    signAccessToken: jest.fn(() => 'access-token'),
    signPendingToken: jest.fn(() => 'pending-token'),
    setAuthCookies: jest.fn(),
    setAccessCookie: jest.fn(),
    setPendingCookie: jest.fn(),
    clearAuthCookies: jest.fn(),
    getPostAuthRedirect: jest.fn(() => '/onboarding'),
  };
  const policy = { evaluate: jest.fn() };
  const sessions = new SessionsService(
    prisma as never,
    cookies as never,
    policy as never,
  );
  const users = {
    markEmailVerified: jest.fn(() => Promise.resolve(verifiedUser)),
  };
  const mail = { isConfigured: jest.fn(() => false) };
  const rateLimits = {
    consume: jest.fn(),
    assertAvailable: jest.fn(),
    reset: jest.fn(),
  };
  const service = new AuthService(
    cookies as never,
    users as never,
    sessions,
    mail as never,
    rateLimits as never,
    {} as never,
  );
  const response = {} as never;

  beforeEach(() => {
    jest.clearAllMocks();
    users.markEmailVerified.mockResolvedValue(verifiedUser);
    mail.isConfigured.mockReturnValue(false);
  });

  it('keeps an existing MFA_VERIFIED session when the email is confirmed', async () => {
    policy.evaluate.mockResolvedValue({
      requiresMfa: true,
      totpConfirmed: true,
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      userId: 'user-1',
      assurance: SessionAssurance.MFA_VERIFIED,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });

    await expect(
      service.verifyEmail(requestUser, '0000', response, '127.0.0.1'),
    ).resolves.toEqual({ redirectTo: '/onboarding' });

    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(cookies.setAuthCookies).not.toHaveBeenCalled();
    expect(cookies.setAccessCookie).toHaveBeenCalledWith(
      response,
      'access-token',
    );
    expect(cookies.signAccessToken).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 'verified-1' }),
      'verified-1',
    );
  });

  it('still issues a password session when MFA is not required', async () => {
    policy.evaluate.mockResolvedValue({
      requiresMfa: false,
      totpConfirmed: false,
    });
    prisma.refreshToken.create.mockResolvedValue({ id: 'password-1' });

    await expect(
      service.verifyEmail(requestUser, '0000', response, '127.0.0.1'),
    ).resolves.toEqual({ redirectTo: '/onboarding' });

    const created = prisma.refreshToken.create.mock.calls[0] as
      | [{ data: { assurance: SessionAssurance } }]
      | undefined;
    expect(created?.[0].data.assurance).toBe(SessionAssurance.PASSWORD);
    expect(cookies.setAuthCookies).toHaveBeenCalled();
    expect(cookies.setPendingCookie).not.toHaveBeenCalled();
  });
});
