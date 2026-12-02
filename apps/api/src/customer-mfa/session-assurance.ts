import { SessionAssurance } from '@contexual/database';

/**
 * What refresh is allowed to do with an existing credential.
 * There is no action that writes a stronger assurance.
 */
export type RefreshAssuranceDecision =
  | { action: 'allow' }
  | { action: 'reject' }
  | { action: 'revoke' };

/**
 * A refresh token issued before MFA verification cannot become a full session.
 * MFA_PENDING is refused outright. A normal PASSWORD session continues only
 * while the current policy does not require MFA. When policy does require MFA,
 * that credential is revoked instead of upgraded.
 */
export function decideRefreshAssurance(
  assurance: SessionAssurance,
  requiresMfa: boolean,
): RefreshAssuranceDecision {
  if (assurance === SessionAssurance.MFA_VERIFIED) {
    return { action: 'allow' };
  }
  if (assurance === SessionAssurance.MFA_PENDING) {
    return { action: 'reject' };
  }
  if (requiresMfa) {
    return { action: 'revoke' };
  }
  return { action: 'allow' };
}
