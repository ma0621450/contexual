import { describe, expect, it } from 'vitest';
import {
  organizationMfaAction,
  organizationMfaReturnPath,
} from './organization-mfa';

describe('organization MFA return path', () => {
  it('accepts only the two policy actions', () => {
    expect(organizationMfaAction('enable')).toBe('enable');
    expect(organizationMfaAction('disable')).toBe('disable');
    expect(organizationMfaAction('https://evil.example')).toBeNull();
    expect(organizationMfaAction('/dashboard?org=other')).toBeNull();
    expect(organizationMfaAction(null)).toBeNull();
  });

  it('returns to settings without an organization id', () => {
    expect(organizationMfaReturnPath('enable')).toBe(
      '/dashboard/settings?mfaAction=enable',
    );
  });
});
