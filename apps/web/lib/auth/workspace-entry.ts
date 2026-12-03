export type WorkspaceEntry = 'recover' | 'onboarding' | 'choose' | 'suspended' | 'ready';

type Membership = {
  organizationId: string;
  suspended: boolean;
};

/**
 * Decide where a signed-in person belongs from the database profile.
 * A stored organization id is ignored unless that membership is still active.
 */
export function workspaceEntry(
  user: {
    activeOrganizationId: string | null;
    role: string | null;
    memberships: Membership[];
  } | null,
): WorkspaceEntry {
  if (!user) return 'recover';

  const unsuspended = user.memberships.filter((membership) => !membership.suspended);
  const active = unsuspended.find(
    (membership) => membership.organizationId === user.activeOrganizationId,
  );
  if (active && user.role) return 'ready';
  if (unsuspended.length > 0) return 'choose';

  const selectedIsSuspended = user.memberships.some(
    (membership) =>
      membership.organizationId === user.activeOrganizationId && membership.suspended,
  );
  if (selectedIsSuspended && user.activeOrganizationId) return 'suspended';
  return 'onboarding';
}
