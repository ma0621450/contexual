import type { MembershipRole } from '@contexual/database';

export const ACCESS_TOKEN_COOKIE = 'contexual_access_token';
export const REFRESH_TOKEN_COOKIE = 'contexual_refresh_token';
/** Short-lived first-factor credential. Not an access token and not a refresh token. */
export const MFA_PENDING_COOKIE = 'contexual_mfa_pending';
/** Short-lived proof that this browser completed Google reauthentication. */
export const MFA_GOOGLE_PROOF_COOKIE = 'contexual_mfa_google_proof';
/** Proof that this browser confirmed Google in order to choose a password. */
export const PASSWORD_SETUP_PROOF_COOKIE = 'contexual_password_setup_proof';
export const MFA_PENDING_PURPOSE = 'mfa_pending' as const;

/**
 * Present only on sessions minted by platform staff impersonation. The grant is
 * re-checked against the database on every request so ending it takes effect
 * immediately rather than at token expiry.
 */
export type ImpersonationClaim = {
  grantId: string;
  platformAdminId: string;
  organizationId: string;
};

export type AccessTokenPayload = {
  sub: string;
  email: string;
  emailVerified: boolean;
  hasMembership: boolean;
  sessionVersion: number;
  /**
   * Id of the RefreshToken this access token was minted from. It is a pointer.
   * MFA assurance is loaded from that row and is never taken from this claim.
   * Absent on sessions issued before customer MFA and on staff impersonation.
   */
  sessionId?: string;
  /**
   * Set only on the MFA pending credential. Normal access tokens omit it,
   * and JwtAuthGuard rejects this purpose.
   */
  purpose?: typeof MFA_PENDING_PURPOSE;
  impersonation?: ImpersonationClaim;
};

export type AuthMembership = {
  id: string;
  organizationId: string;
  role: MembershipRole;
  suspended: boolean;
  activeClientId?: string | null;
};

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  emailVerifiedAt: Date | null;
  googleSub?: string | null;
  sessionVersion: number;
  activeOrganizationId: string | null;
  memberships: AuthMembership[];
  /** RefreshToken id for this request. Absent on legacy and impersonation sessions. */
  sessionId?: string;
  impersonation?: ImpersonationClaim;
};

export type AuthUserWithPassword = AuthUser & {
  passwordHash: string;
};

export function getActiveMembership(user: AuthUser): AuthMembership | null {
  if (!user.activeOrganizationId) {
    return null;
  }

  return (
    user.memberships.find(
      (membership) =>
        membership.organizationId === user.activeOrganizationId &&
        !membership.suspended,
    ) ?? null
  );
}
