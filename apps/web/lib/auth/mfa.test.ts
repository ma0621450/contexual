import { describe, expect, it } from 'vitest';
import {
  classifyMfaError,
  isMfaApiPath,
  isMfaLoginStep,
  mfaLoginPath,
  recoveryCodesDocument,
  requiresFreshMfaLogin,
  sessionDestination,
  settledAppPath,
} from './mfa';

describe('customer MFA navigation', () => {
  it('opens chat directly when the session target is only the dashboard redirect', () => {
    expect(settledAppPath('/dashboard')).toBe('/dashboard/chat');
    expect(settledAppPath('/dashboard/settings?mfaAction=enable')).toBe(
      '/dashboard/settings?mfaAction=enable',
    );
    expect(settledAppPath('/onboarding')).toBe('/onboarding');
  });

  it('does not send a removed member back to a saved dashboard address', () => {
    expect(
      sessionDestination({ requiresMfa: false, redirectTo: '/onboarding' }, '/dashboard', '/dashboard/chat'),
    ).toBe('/onboarding');
    expect(
      sessionDestination(
        { requiresMfa: false, redirectTo: '/dashboard' },
        '/dashboard',
        '/dashboard/settings',
      ),
    ).toBe('/dashboard/settings');
  });

  it('sends a required step to the verification screen instead of the dashboard', () => {
    expect(sessionDestination({ requiresMfa: true, totpConfirmed: false })).toBe(
      '/login?mfa=required&setup=1',
    );
    expect(mfaLoginPath(true, '/dashboard/chat')).toBe(
      '/login?mfa=required&setup=0&from=%2Fdashboard%2Fchat',
    );
  });

  it('recognizes the pending sign-in step and its API routes', () => {
    expect(isMfaLoginStep('/login', 'required')).toBe(true);
    expect(isMfaLoginStep('/login', null)).toBe(false);
    expect(isMfaLoginStep('/dashboard', 'required')).toBe(false);
    expect(isMfaApiPath('/auth/mfa/verify')).toBe(true);
    expect(isMfaApiPath('/auth/mfa/cancel')).toBe(true);
    expect(isMfaApiPath('/auth/mfa/account/disable')).toBe(false);
    expect(isMfaApiPath('/auth/login')).toBe(false);
  });

  it('classifies invalid codes, rate limits, and expired pending credentials', () => {
    expect(classifyMfaError(401, 'Invalid authentication code')).toBe('invalid');
    expect(classifyMfaError(400, 'Invalid authentication code')).toBe('invalid');
    expect(classifyMfaError(401, 'Invalid recovery code')).toBe('invalid');
    expect(classifyMfaError(401, 'Unauthorized')).toBe('expired');
    expect(classifyMfaError(429, 'Too many attempts. Please wait 15 minutes and try again.', 'RATE_LIMITED')).toBe(
      'rate-limit',
    );
  });

  it('asks for a fresh sign-in when a full session cannot enter an enforcing workspace', () => {
    expect(
      requiresFreshMfaLogin({
        status: 401,
        error: 'MFA verification is required',
      }),
    ).toBe(true);
    expect(requiresFreshMfaLogin({ status: 403, error: 'Switch denied' })).toBe(false);
  });

  it('builds a one-time recovery document without writing browser storage', () => {
    expect(recoveryCodesDocument(['AAAA-BBBB'])).toContain('AAAA-BBBB');
    expect(recoveryCodesDocument(['AAAA-BBBB'])).toContain('will not show these codes again');
  });
});
