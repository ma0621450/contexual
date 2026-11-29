import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getConnectors, getCurrentUser } from '@/lib/api/server';
import { ConnectorsClient } from './ConnectorsClient';

export default async function ConnectorsPage() {
  const user = await getCurrentUser();

  if (!user) {
    redirect('/login');
  }

  if (!user.emailVerifiedAt) {
    redirect('/verify-email');
  }

  if (!user.activeOrganizationId || user.memberships.length === 0) {
    redirect('/onboarding');
  }

  const connectors = await getConnectors();

  return (
    <Suspense fallback={<div className="p-8 text-sm text-muted-foreground">Loading connectors…</div>}>
      <ConnectorsClient
        isAdmin={user.role === 'ADMIN'}
        googleConfigured={connectors?.googleConfigured ?? false}
        connections={connectors?.connections ?? []}
      />
    </Suspense>
  );
}
