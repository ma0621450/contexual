import type { Response } from 'express';
import { AuthService } from './auth.service';
import { GoogleAuthService } from './google-auth.service';
import type { AuthUser } from './auth.types';

const user: AuthUser = {
  id: 'user-1',
  email: 'member@example.com',
  name: 'Member',
  emailVerifiedAt: new Date(),
  sessionVersion: 1,
  activeOrganizationId: 'org-1',
  memberships: [
    {
      id: 'membership-1',
      organizationId: 'org-1',
      role: 'MEMBER',
      suspended: false,
    },
  ],
};

describe('customer login step-up', () => {
  const sessions = { establishSession: jest.fn() };
  const cookies = { getPostAuthRedirect: jest.fn(() => '/dashboard') };
  const auth = new AuthService(
    cookies as never,
    {} as never,
    sessions as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const google = new GoogleAuthService(
    {} as never,
    sessions as never,
    cookies as never,
    {} as never,
    {} as never,
  );
  const response = { redirect: jest.fn() };

  beforeEach(() => jest.clearAllMocks());

  it('preserves a normal session when MFA is not required', async () => {
    sessions.establishSession.mockResolvedValue({ kind: 'full' });

    await expect(auth.login(user, {} as Response)).resolves.toEqual({
      requiresMfa: false,
      redirectTo: '/dashboard',
      user: { id: user.id, email: user.email, name: user.name },
    });
  });

  it('does not issue a full session when password login requires MFA', async () => {
    sessions.establishSession.mockResolvedValue({
      kind: 'mfa_pending',
      totpConfirmed: true,
    });

    await expect(auth.login(user, {} as Response)).resolves.toEqual({
      requiresMfa: true,
      totpConfirmed: true,
      redirectTo: '/login?mfa=required',
    });
  });

  it('sends Google sign-in to the MFA step instead of the dashboard', async () => {
    sessions.establishSession.mockResolvedValue({
      kind: 'mfa_pending',
      totpConfirmed: false,
    });

    await google.startCustomerSession(user, response as never, '/dashboard');

    expect(response.redirect).toHaveBeenCalledWith(
      'http://localhost:3000/login?mfa=required',
    );
  });

  it('keeps the Google return path when MFA is not required', async () => {
    sessions.establishSession.mockResolvedValue({ kind: 'full' });

    await google.startCustomerSession(
      user,
      response as never,
      '/dashboard/chat',
    );

    expect(response.redirect).toHaveBeenCalledWith(
      'http://localhost:3000/dashboard/chat',
    );
  });
});
