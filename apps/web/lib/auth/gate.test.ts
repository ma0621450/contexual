import { describe, expect, it } from 'vitest';
import { gateRedirect } from './gate';

const member = { emailVerified: true, hasMembership: true };
const removed = { emailVerified: true, hasMembership: false };

describe('proxy membership gate', () => {
  it('opens chat for an active member', () => {
    expect(
      gateRedirect({
        pathname: '/login',
        search: '',
        searchParams: new URLSearchParams(),
        payload: member,
      }),
    ).toBe('/dashboard/chat');
    expect(
      gateRedirect({
        pathname: '/dashboard/chat',
        search: '',
        searchParams: new URLSearchParams(),
        payload: member,
      }),
    ).toBeNull();
  });

  it('sends a removed member away from the dashboard and keeps onboarding open', () => {
    expect(
      gateRedirect({
        pathname: '/dashboard',
        search: '',
        searchParams: new URLSearchParams(),
        payload: removed,
      }),
    ).toBe('/onboarding?reason=membership');
    expect(
      gateRedirect({
        pathname: '/onboarding',
        search: '?reason=membership',
        searchParams: new URLSearchParams('reason=membership'),
        payload: member,
      }),
    ).toBeNull();
  });

  it('does not bounce a revoked session between login and the dashboard', () => {
    expect(
      gateRedirect({
        pathname: '/login',
        search: '?reauth=1',
        searchParams: new URLSearchParams('reauth=1'),
        payload: member,
      }),
    ).toBeNull();
  });

  it('still lets an active member skip the generic onboarding screen', () => {
    expect(
      gateRedirect({
        pathname: '/onboarding',
        search: '',
        searchParams: new URLSearchParams(),
        payload: member,
      }),
    ).toBe('/dashboard/chat');
    expect(
      gateRedirect({
        pathname: '/onboarding',
        search: '?invite=invite-token',
        searchParams: new URLSearchParams('invite=invite-token'),
        payload: member,
      }),
    ).toBeNull();
  });

  it('sends a signed-out visitor to login and leaves the MFA step alone', () => {
    expect(
      gateRedirect({
        pathname: '/dashboard/chat',
        search: '',
        searchParams: new URLSearchParams(),
        payload: null,
      }),
    ).toBe('/login?from=%2Fdashboard%2Fchat');
    expect(
      gateRedirect({
        pathname: '/login',
        search: '?mfa=required',
        searchParams: new URLSearchParams('mfa=required'),
        payload: null,
      }),
    ).toBeNull();
  });
});
