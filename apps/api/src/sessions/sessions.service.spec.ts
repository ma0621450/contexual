import { UnauthorizedException } from '@nestjs/common';
import { SessionAssurance } from '@contexual/database';
import { hashRefreshToken } from '../auth/auth.utils';
import { SessionsService } from './sessions.service';

describe('SessionsService customer MFA assurance', () => {
  const storedUser = {
    id: 'user-1',
    email: 'member@example.com',
    name: 'Member',
    emailVerifiedAt: new Date(),
    sessionVersion: 3,
    activeOrganizationId: 'org-1',
    memberships: [],
  };
  const prisma = {
    refreshToken: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    $transaction: jest.fn(),
  };
  const cookies = {
    getRefreshTokenExpiry: jest.fn(() => new Date('2030-01-01T00:00:00.000Z')),
    pendingExpiresAt: jest.fn(() => new Date('2030-01-01T00:10:00.000Z')),
    signAccessToken: jest.fn(() => 'access-token'),
    signPendingToken: jest.fn(() => 'pending-token'),
    setAuthCookies: jest.fn(),
    setAccessCookie: jest.fn(),
    setPendingCookie: jest.fn(),
    clearPendingCookie: jest.fn(),
    clearAuthCookies: jest.fn(),
    readToken: jest.fn(),
  };
  const mfaPolicy = { evaluate: jest.fn() };
  const service = new SessionsService(
    prisma as never,
    cookies as never,
    mfaPolicy as never,
  );
  const response = {} as never;

  beforeEach(() => {
    jest.clearAllMocks();
    mfaPolicy.evaluate.mockResolvedValue({ requiresMfa: false });
  });

  it('issues a normal session and points the access token at that refresh row', async () => {
    prisma.refreshToken.create.mockResolvedValue({ id: 'session-1' });

    await service.createSession(storedUser, response);

    const created = prisma.refreshToken.create.mock.calls[0] as
      | [{ data: { userId: string; assurance: SessionAssurance } }]
      | undefined;
    expect(created?.[0].data.userId).toBe('user-1');
    expect(created?.[0].data.assurance).toBe(SessionAssurance.PASSWORD);
    expect(cookies.signAccessToken).toHaveBeenCalledWith(
      storedUser,
      'session-1',
    );
    expect(prisma.refreshToken.update).not.toHaveBeenCalled();
  });

  it('refreshes an existing normal session without changing its assurance', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      user: storedUser,
    });

    await expect(service.refresh('refresh-token', response)).resolves.toEqual({
      ok: true,
    });

    expect(prisma.refreshToken.update).not.toHaveBeenCalled();
    expect(cookies.signAccessToken).toHaveBeenCalledWith(
      storedUser,
      'session-1',
    );
    expect(cookies.setAccessCookie).toHaveBeenCalledWith(
      response,
      'access-token',
    );
  });

  it('revokes a pre-MFA refresh token instead of promoting it', async () => {
    mfaPolicy.evaluate.mockResolvedValue({ requiresMfa: true });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      user: storedUser,
    });

    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.refresh('refresh-token', response),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    const revoked = prisma.refreshToken.updateMany.mock.calls[0] as
      | [{ where: { id: string }; data: { revokedAt: Date } }]
      | undefined;
    expect(revoked?.[0].where.id).toBe('session-1');
    expect(revoked?.[0].data.revokedAt).toBeInstanceOf(Date);
    expect(cookies.clearAuthCookies).toHaveBeenCalledWith(response);
    expect(cookies.setAccessCookie).not.toHaveBeenCalled();
  });

  it('does not turn an MFA-pending credential into an access token', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      assurance: SessionAssurance.MFA_PENDING,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      user: storedUser,
    });

    await expect(
      service.refresh('refresh-token', response),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(prisma.refreshToken.update).not.toHaveBeenCalled();
    expect(cookies.clearAuthCookies).not.toHaveBeenCalled();
    expect(cookies.setAccessCookie).not.toHaveBeenCalled();
  });

  it('continues an MFA-verified credential without rewriting assurance', async () => {
    mfaPolicy.evaluate.mockResolvedValue({ requiresMfa: true });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      assurance: SessionAssurance.MFA_VERIFIED,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      user: storedUser,
    });

    await expect(service.refresh('refresh-token', response)).resolves.toEqual({
      ok: true,
    });

    expect(prisma.refreshToken.update).not.toHaveBeenCalled();
    expect(cookies.signAccessToken).toHaveBeenCalledWith(
      storedUser,
      'session-1',
    );
  });

  it('keeps the existing full session when MFA is not required', async () => {
    prisma.refreshToken.create.mockResolvedValue({ id: 'session-1' });

    await expect(
      service.establishSession(storedUser, response),
    ).resolves.toEqual({
      kind: 'full',
    });

    const created = prisma.refreshToken.create.mock.calls[0] as
      | [{ data: { assurance: SessionAssurance } }]
      | undefined;
    expect(created?.[0].data.assurance).toBe(SessionAssurance.PASSWORD);
    expect(cookies.setPendingCookie).not.toHaveBeenCalled();
  });

  it('issues a pending credential instead of a full session when MFA is required', async () => {
    mfaPolicy.evaluate.mockResolvedValue({
      requiresMfa: true,
      totpConfirmed: false,
    });
    prisma.refreshToken.create.mockResolvedValue({ id: 'pending-1' });

    await expect(
      service.establishSession(storedUser, response),
    ).resolves.toEqual({
      kind: 'mfa_pending',
      totpConfirmed: false,
    });

    const created = prisma.refreshToken.create.mock.calls[0] as
      | [{ data: { assurance: SessionAssurance } }]
      | undefined;
    expect(created?.[0].data.assurance).toBe(SessionAssurance.MFA_PENDING);
    expect(cookies.clearAuthCookies).toHaveBeenCalledWith(response);
    expect(cookies.signPendingToken).toHaveBeenCalledWith(
      storedUser,
      'pending-1',
    );
    expect(cookies.setPendingCookie).toHaveBeenCalledWith(
      response,
      'pending-token',
    );
    expect(cookies.setAuthCookies).not.toHaveBeenCalled();
  });

  it('replaces a live pending credential with an MFA-verified session', async () => {
    prisma.$transaction.mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.refreshToken.create.mockResolvedValue({ id: 'verified-1' });

    await service.completeVerifiedSession(storedUser, 'pending-1', response);

    const revoked = prisma.refreshToken.updateMany.mock.calls[0] as
      | [{ where: { id: string; assurance: SessionAssurance } }]
      | undefined;
    expect(revoked?.[0].where).toEqual(
      expect.objectContaining({
        id: 'pending-1',
        assurance: SessionAssurance.MFA_PENDING,
      }),
    );
    const created = prisma.refreshToken.create.mock.calls[0] as
      | [{ data: { assurance: SessionAssurance } }]
      | undefined;
    expect(created?.[0].data.assurance).toBe(SessionAssurance.MFA_VERIFIED);
    expect(cookies.signAccessToken).toHaveBeenCalledWith(
      storedUser,
      'verified-1',
    );
    expect(cookies.setAuthCookies).toHaveBeenCalled();
  });

  it('does not issue a full session when the pending credential is expired or already used', async () => {
    prisma.$transaction.mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.completeVerifiedSession(storedUser, 'pending-1', response),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(cookies.setAuthCookies).not.toHaveBeenCalled();
  });

  it('does not issue a session when the factor update fails', async () => {
    prisma.$transaction.mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.completeVerifiedSession(storedUser, 'pending-1', response, () =>
        Promise.reject(
          new UnauthorizedException('Invalid authentication code'),
        ),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.refreshToken.create).not.toHaveBeenCalled();
    expect(cookies.setAuthCookies).not.toHaveBeenCalled();
  });

  it('rejects a second use of a pending credential that was already accepted', async () => {
    prisma.$transaction.mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.refreshToken.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    prisma.refreshToken.create.mockResolvedValue({ id: 'verified-1' });

    await service.completeVerifiedSession(storedUser, 'pending-1', response);
    await expect(
      service.completeVerifiedSession(storedUser, 'pending-1', response),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.refreshToken.create).toHaveBeenCalledTimes(1);
  });

  it('revokes the pending refresh row on logout and still clears cookies', async () => {
    cookies.readToken.mockReturnValue({
      sub: 'user-1',
      purpose: 'mfa_pending',
      sessionId: 'pending-1',
    });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

    await expect(
      service.logout('refresh-secret', response, 'pending-jwt'),
    ).resolves.toEqual({ ok: true });

    const calls = prisma.refreshToken.updateMany.mock.calls as Array<
      [
        {
          where: {
            tokenHash?: string;
            id?: string;
            assurance?: SessionAssurance;
          };
        },
      ]
    >;
    expect(typeof calls[0]?.[0].where.tokenHash).toBe('string');
    expect(calls[1]?.[0].where).toMatchObject({
      id: 'pending-1',
      userId: 'user-1',
      assurance: SessionAssurance.MFA_PENDING,
    });
    expect(cookies.clearAuthCookies).toHaveBeenCalledWith(response);
  });

  it('replaces a live password session with a pending challenge when enforcement starts', async () => {
    const secret = 'refresh-secret';
    mfaPolicy.evaluate.mockResolvedValue({
      requiresMfa: true,
      totpConfirmed: true,
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(secret),
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });
    prisma.$transaction.mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.refreshToken.findUnique
      .mockResolvedValueOnce({
        id: 'session-1',
        userId: 'user-1',
        tokenHash: hashRefreshToken(secret),
        assurance: SessionAssurance.PASSWORD,
        revokedAt: null,
        expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      })
      .mockResolvedValueOnce({
        userId: 'user-1',
        tokenHash: hashRefreshToken(secret),
        assurance: SessionAssurance.PASSWORD,
        revokedAt: null,
      });
    prisma.refreshToken.create.mockResolvedValue({ id: 'pending-2' });

    await expect(
      service.beginMfaChallenge(
        { ...storedUser, sessionId: 'session-1' },
        secret,
        response,
      ),
    ).resolves.toEqual({
      requiresMfa: true,
      totpConfirmed: true,
      redirectTo: '/login?mfa=required',
    });

    const revoked = prisma.refreshToken.updateMany.mock.calls[0] as
      | [{ where: { id: string; assurance: SessionAssurance } }]
      | undefined;
    expect(revoked?.[0].where).toMatchObject({
      id: 'session-1',
      assurance: SessionAssurance.PASSWORD,
      replacedBySessionId: null,
    });
    const replacement = revoked?.[0] as
      | { data?: { replacedBySessionId?: string } }
      | undefined;
    expect(replacement?.data?.replacedBySessionId).toBe('pending-2');
    const created = prisma.refreshToken.create.mock.calls[0] as
      | [{ data: { assurance: SessionAssurance; userId: string } }]
      | undefined;
    expect(created?.[0].data.assurance).toBe(SessionAssurance.MFA_PENDING);
    expect(created?.[0].data.userId).toBe('user-1');
    expect(cookies.setPendingCookie).toHaveBeenCalledWith(
      response,
      'pending-token',
    );
    expect(cookies.setAuthCookies).not.toHaveBeenCalled();
  });

  it('leaves an MFA-verified session in place when step-up is requested', async () => {
    const secret = 'refresh-secret';
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(secret),
      assurance: SessionAssurance.MFA_VERIFIED,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });

    await expect(
      service.beginMfaChallenge(
        { ...storedUser, sessionId: 'session-1' },
        secret,
        response,
      ),
    ).resolves.toEqual({
      requiresMfa: false,
      assurance: 'MFA_VERIFIED',
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(cookies.clearAuthCookies).not.toHaveBeenCalled();
  });

  it('does not replace a password session when enrollment was not requested', async () => {
    const secret = 'refresh-secret';
    mfaPolicy.evaluate.mockResolvedValue({
      requiresMfa: false,
      totpConfirmed: false,
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(secret),
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });

    await expect(
      service.beginMfaChallenge(
        { ...storedUser, sessionId: 'session-1' },
        secret,
        response,
      ),
    ).resolves.toEqual({ requiresMfa: false, assurance: 'PASSWORD' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(cookies.setPendingCookie).not.toHaveBeenCalled();
  });

  it('starts enrollment for an administrator who has no authenticator', async () => {
    const secret = 'refresh-secret';
    mfaPolicy.evaluate.mockResolvedValue({
      requiresMfa: false,
      totpConfirmed: false,
    });
    prisma.$transaction.mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(secret),
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });
    prisma.refreshToken.create.mockResolvedValue({ id: 'pending-enroll' });

    await expect(
      service.beginMfaChallenge(
        { ...storedUser, sessionId: 'session-1' },
        secret,
        response,
        { enroll: true },
      ),
    ).resolves.toEqual({
      requiresMfa: true,
      totpConfirmed: false,
      redirectTo: '/login?mfa=required',
    });
    expect(cookies.setPendingCookie).toHaveBeenCalledWith(
      response,
      'pending-token',
    );
    expect(cookies.setAuthCookies).not.toHaveBeenCalled();
    expect(cookies.clearAuthCookies).not.toHaveBeenCalled();
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('keeps the password session usable after optional enrollment is cancelled', async () => {
    const secret = 'refresh-secret';
    mfaPolicy.evaluate.mockResolvedValue({
      requiresMfa: false,
      totpConfirmed: false,
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(secret),
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      user: storedUser,
    });
    prisma.refreshToken.create.mockResolvedValue({ id: 'pending-enroll' });
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });

    await service.beginMfaChallenge(
      { ...storedUser, sessionId: 'session-1' },
      secret,
      response,
      { enroll: true },
    );
    await expect(
      service.cancelOptionalEnrollment(
        { ...storedUser, sessionId: 'pending-enroll' },
        response,
      ),
    ).resolves.toEqual({ cancelled: true, requiresMfa: false });

    const revoked = prisma.refreshToken.updateMany.mock.calls[0] as
      | [{ where: { id: string; assurance: SessionAssurance } }]
      | undefined;
    expect(revoked?.[0].where.id).toBe('pending-enroll');
    expect(revoked?.[0].where.assurance).toBe(SessionAssurance.MFA_PENDING);
    expect(cookies.clearPendingCookie).toHaveBeenCalledWith(response);
    expect(cookies.clearAuthCookies).not.toHaveBeenCalled();
    expect(cookies.setAuthCookies).not.toHaveBeenCalled();

    await expect(service.refresh(secret, response)).resolves.toEqual({
      ok: true,
    });
  });

  it('does not restore a session when MFA is required and enrollment is cancelled', async () => {
    mfaPolicy.evaluate.mockResolvedValue({
      requiresMfa: true,
      totpConfirmed: false,
    });

    await expect(
      service.cancelOptionalEnrollment(
        { ...storedUser, sessionId: 'pending-required' },
        response,
      ),
    ).resolves.toEqual({ cancelled: false, requiresMfa: true });

    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(cookies.clearPendingCookie).not.toHaveBeenCalled();
    expect(cookies.clearAuthCookies).not.toHaveBeenCalled();
    expect(cookies.setAuthCookies).not.toHaveBeenCalled();
  });

  it('leaves the password session usable when optional enrollment expires unused', async () => {
    const secret = 'refresh-secret';
    mfaPolicy.evaluate.mockResolvedValue({
      requiresMfa: false,
      totpConfirmed: false,
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(secret),
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      user: storedUser,
    });
    prisma.refreshToken.create.mockResolvedValue({ id: 'pending-expired' });

    await service.beginMfaChallenge(
      { ...storedUser, sessionId: 'session-1' },
      secret,
      response,
      { enroll: true },
    );
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(cookies.clearAuthCookies).not.toHaveBeenCalled();

    await expect(service.refresh(secret, response)).resolves.toEqual({
      ok: true,
    });
  });

  it('retires the password credential only after optional enrollment succeeds', async () => {
    const secret = 'refresh-secret';
    prisma.$transaction.mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prisma.refreshToken.create.mockResolvedValue({ id: 'verified-1' });

    await service.completeVerifiedSession(
      storedUser,
      'pending-enroll',
      response,
      undefined,
      undefined,
      secret,
    );

    const passwordUpdate = prisma.refreshToken.updateMany.mock.calls.find(
      (call) => {
        const where = (call[0] as { where?: { assurance?: SessionAssurance } })
          .where;
        return where?.assurance === SessionAssurance.PASSWORD;
      },
    ) as [{ where: { tokenHash: string }; data: { replacedBySessionId: string } }] | undefined;
    expect(passwordUpdate?.[0].where.tokenHash).toBe(hashRefreshToken(secret));
    expect(passwordUpdate?.[0].data.replacedBySessionId).toBe('verified-1');
    expect(cookies.setAuthCookies).toHaveBeenCalled();
  });

  it('does not start enrollment when an authenticator is already confirmed', async () => {
    const secret = 'refresh-secret';
    mfaPolicy.evaluate.mockResolvedValue({
      requiresMfa: false,
      totpConfirmed: true,
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(secret),
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });

    await expect(
      service.beginMfaChallenge(
        { ...storedUser, sessionId: 'session-1' },
        secret,
        response,
        { enroll: true },
      ),
    ).resolves.toEqual({ requiresMfa: false, assurance: 'PASSWORD' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not start a challenge when the refresh cookie belongs to another session', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken('real-secret'),
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });

    await expect(
      service.beginMfaChallenge(
        { ...storedUser, sessionId: 'session-1' },
        'other-secret',
        response,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('does not issue a pending session when the password credential was already consumed', async () => {
    const secret = 'refresh-secret';
    mfaPolicy.evaluate.mockResolvedValue({
      requiresMfa: true,
      totpConfirmed: false,
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      id: 'session-1',
      userId: 'user-1',
      tokenHash: hashRefreshToken(secret),
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });
    prisma.$transaction.mockImplementation(
      async (callback: (tx: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    );
    prisma.refreshToken.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.beginMfaChallenge(
        { ...storedUser, sessionId: 'session-1' },
        secret,
        response,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(cookies.setPendingCookie).not.toHaveBeenCalled();
    expect(cookies.setAuthCookies).not.toHaveBeenCalled();
  });

  it('still logs out when the pending credential cannot be read', async () => {
    cookies.readToken.mockImplementation(() => {
      throw new Error('invalid');
    });

    await expect(
      service.logout(undefined, response, 'copied-pending'),
    ).resolves.toEqual({ ok: true });
    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(cookies.clearAuthCookies).toHaveBeenCalledWith(response);
  });
});
