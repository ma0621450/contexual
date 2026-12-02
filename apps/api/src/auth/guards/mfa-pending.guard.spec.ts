import { UnauthorizedException } from '@nestjs/common';
import { SessionAssurance } from '@contexual/database';
import type { ExecutionContext } from '@nestjs/common';
import { MFA_PENDING_COOKIE, MFA_PENDING_PURPOSE } from '../auth.types';
import { MfaPendingGuard } from './mfa-pending.guard';

describe('MfaPendingGuard', () => {
  const cookies = { readToken: jest.fn() };
  const users = { findByIdWithMemberships: jest.fn() };
  const prisma = { refreshToken: { findUnique: jest.fn() } };
  const guard = new MfaPendingGuard(
    cookies as never,
    users as never,
    prisma as never,
  );
  const user = {
    id: 'user-1',
    email: 'member@example.com',
    sessionVersion: 2,
    memberships: [],
  };

  function context(token?: string) {
    const request: {
      cookies: Record<string, string | undefined>;
      user?: unknown;
    } = { cookies: {} };
    if (token) request.cookies[MFA_PENDING_COOKIE] = token;
    return {
      request,
      execution: {
        switchToHttp: () => ({ getRequest: () => request }),
      } as ExecutionContext,
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    users.findByIdWithMemberships.mockResolvedValue(user);
  });

  it('rejects a request without a pending credential', async () => {
    const { execution } = context();
    await expect(guard.canActivate(execution)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects an expired pending token', async () => {
    cookies.readToken.mockImplementation(() => {
      throw new Error('jwt expired');
    });
    const { execution } = context('expired-token');

    await expect(guard.canActivate(execution)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects a normal access token presented as the pending credential', async () => {
    cookies.readToken.mockReturnValue({
      sub: user.id,
      sessionVersion: user.sessionVersion,
      sessionId: 'session-1',
    });
    const { execution } = context('access-token');

    await expect(guard.canActivate(execution)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();
  });

  it('rejects a pending row that is expired, revoked, or not pending', async () => {
    cookies.readToken.mockReturnValue({
      sub: user.id,
      purpose: MFA_PENDING_PURPOSE,
      sessionVersion: user.sessionVersion,
      sessionId: 'pending-1',
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      userId: user.id,
      assurance: SessionAssurance.MFA_PENDING,
      revokedAt: null,
      expiresAt: new Date(Date.now() - 1_000),
    });
    const { execution } = context('pending-token');

    await expect(guard.canActivate(execution)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('accepts a live pending credential and remembers its session', async () => {
    cookies.readToken.mockReturnValue({
      sub: user.id,
      purpose: MFA_PENDING_PURPOSE,
      sessionVersion: user.sessionVersion,
      sessionId: 'pending-1',
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      userId: user.id,
      assurance: SessionAssurance.MFA_PENDING,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });
    const { request, execution } = context('pending-token');

    await expect(guard.canActivate(execution)).resolves.toBe(true);
    expect(request.user).toMatchObject({ id: user.id, sessionId: 'pending-1' });
  });
});
