export type OrganizationMfaStatus = {
  enforceMfa: boolean;
  activeMemberCount: number;
  confirmedMemberCount: number;
  unenrolledMemberCount: number;
  canEnable: boolean;
  reason: string | null;
  reasonCode: 'organization_suspended' | 'no_eligible_admin' | null;
};

export type OrganizationMfaAction = 'enable' | 'disable';

export function organizationMfaAction(
  value: string | null | undefined,
): OrganizationMfaAction | null {
  if (value === 'enable' || value === 'disable') return value;
  return null;
}

/** Fixed settings return. Callers cannot supply an organization id or an open redirect. */
export function organizationMfaReturnPath(action: OrganizationMfaAction): string {
  return `/dashboard/settings?mfaAction=${action}`;
}

export function isOrganizationMfaStatus(
  value: unknown,
): value is OrganizationMfaStatus {
  if (typeof value !== 'object' || value === null) return false;
  const status = value as Partial<OrganizationMfaStatus>;
  return (
    typeof status.enforceMfa === 'boolean' &&
    typeof status.activeMemberCount === 'number' &&
    typeof status.confirmedMemberCount === 'number' &&
    typeof status.unenrolledMemberCount === 'number' &&
    typeof status.canEnable === 'boolean'
  );
}
