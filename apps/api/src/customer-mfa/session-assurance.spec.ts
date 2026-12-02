import { SessionAssurance } from '@contexual/database';
import { decideRefreshAssurance } from './session-assurance';

describe('refresh session assurance', () => {
  it('continues a normal session while MFA is not required', () => {
    expect(decideRefreshAssurance(SessionAssurance.PASSWORD, false)).toEqual({
      action: 'allow',
    });
  });

  it('does not promote a normal session when MFA is required', () => {
    expect(decideRefreshAssurance(SessionAssurance.PASSWORD, true)).toEqual({
      action: 'revoke',
    });
  });

  it('does not promote an MFA-pending credential into a full session', () => {
    expect(decideRefreshAssurance(SessionAssurance.MFA_PENDING, false)).toEqual(
      { action: 'reject' },
    );
    expect(decideRefreshAssurance(SessionAssurance.MFA_PENDING, true)).toEqual({
      action: 'reject',
    });
  });

  it('continues a session that already completed MFA', () => {
    expect(decideRefreshAssurance(SessionAssurance.MFA_VERIFIED, true)).toEqual(
      { action: 'allow' },
    );
    expect(
      decideRefreshAssurance(SessionAssurance.MFA_VERIFIED, false),
    ).toEqual({ action: 'allow' });
  });
});
