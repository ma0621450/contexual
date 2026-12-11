import { redirect } from 'next/navigation';
import { DashboardShell } from '@/components/dashboard/DashboardShell';
import { ImpersonationBanner } from '@/components/dashboard/ImpersonationBanner';
import { SuspendedAccess } from '@/components/dashboard/SuspendedAccess';
import { getCurrentUser, getOrganizations } from '@/lib/api/server';
import { workspaceEntry } from '@/lib/auth/workspace-entry';

export default async function DashboardLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const user = await getCurrentUser();

  const entry = workspaceEntry(user);
  if (entry === 'recover') redirect('/auth/session');
  if (!user) redirect('/auth/session');

  if (!user.emailVerifiedAt) {
    redirect('/verify-email');
  }

  if (entry === 'onboarding') redirect('/onboarding?reason=membership');
  if (entry === 'choose') redirect('/auth/session?select=1');

  const organizations = await getOrganizations();

  if (entry === 'suspended' && user.activeOrganizationId) {
    return (
      <SuspendedAccess
        organizations={organizations}
        activeOrganizationId={user.activeOrganizationId}
      />
    );
  }

  const activeMembership = user.memberships.find(
    (membership) =>
      membership.organizationId === user.activeOrganizationId &&
      !membership.suspended,
  );

  if (!activeMembership || !user.role || !user.activeOrganizationId) {
    redirect('/onboarding?reason=membership');
  }

  return (
    <DashboardShell
      isAdmin={user.role === 'ADMIN'}
      user={{ name: user.name, email: user.email, role: user.role }}
      organizations={organizations}
      activeOrganizationId={user.activeOrganizationId}
      activeClientId={user.activeClientId ?? null}
      banner={user.isImpersonated ? <ImpersonationBanner /> : null}
    >
      {children}
    </DashboardShell>
  );
}
