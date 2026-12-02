import { describe, expect, it } from 'vitest';
import { readAccessSession } from './jwt';

describe('readAccessSession', () => {
  it('rejects an MFA pending credential as a customer session', () => {
    expect(
      readAccessSession({
        sub: 'user-1',
        email: 'member@example.com',
        emailVerified: true,
        hasMembership: true,
        sessionVersion: 1,
        purpose: 'mfa_pending',
      }),
    ).toBeNull();
  });

  it('accepts a normal access token', () => {
    expect(
      readAccessSession({
        sub: 'user-1',
        email: 'member@example.com',
        emailVerified: true,
        hasMembership: true,
        sessionVersion: 1,
      }),
    ).toMatchObject({ sub: 'user-1', emailVerified: true });
  });
});