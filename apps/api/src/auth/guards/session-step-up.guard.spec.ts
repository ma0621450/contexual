import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import { ACCESS_TOKEN_COOKIE, MFA_PENDING_PURPOSE } from '../auth.types';
import { SessionStepUpGuard } from './session-step-up.guard';

describe('SessionStepUpGuard', () => {
  const cookies = { readToken: jest.fn() };
  const users = { findByIdWithMemberships: jest.fn() };
  const guard = new SessionStepUpGuard(cookies as never, users as never);
  const user = {
    id: 'user-1',
    email: 'member@example.com',
    sessionVersion: 2,
    memberships: [],
  };

  function context(token?: string) {
    const request: {
      cookies: Record<string, string | undefined>;
      user?: { sessionId?: string };
    } = { cookies: {} };
    if (token) request.cookies[ACCESS_TOKEN_COOKIE] = token;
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

  it('binds the request to the session named by the access token', async () => {
    cookies.readToken.mockReturnValue({
      sub: user.id,
      sessionVersion: user.sessionVersion,
      sessionId: 'session-1',
    });
    const { request, execution } = context('access-token');

    await expect(guard.canActivate(execution)).resolves.toBe(true);
    expect(request.user?.sessionId).toBe('session-1');
  });

  it('rejects a pending credential and a token with no server session', async () => {
    cookies.readToken.mockReturnValue({
      sub: user.id,
      purpose: MFA_PENDING_PURPOSE,
      sessionVersion: user.sessionVersion,
      sessionId: 'pending-1',
    });
    const pending = context('pending-token');
    await expect(guard.canActivate(pending.execution)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    cookies.readToken.mockReturnValue({
      sub: user.id,
      sessionVersion: user.sessionVersion,
    });
    const legacy = context('legacy-token');
    await expect(guard.canActivate(legacy.execution)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('rejects an impersonation token before a challenge can be minted', async () => {
    cookies.readToken.mockReturnValue({
      sub: user.id,
      sessionVersion: user.sessionVersion,
      sessionId: 'session-1',
      impersonation: { grantId: 'grant-1' },
    });
    const { execution } = context('staff-token');

    await expect(guard.canActivate(execution)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(users.findByIdWithMemberships).not.toHaveBeenCalled();
  });
});
