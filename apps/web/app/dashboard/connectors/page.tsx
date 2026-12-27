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
    <Suspense
      fallback={
        <div className="mx-auto w-full max-w-[1118px] px-4 pt-8 pb-10 text-sm text-[#a1a1aa] sm:px-6">
          Loading connectors…
        </div>
      }
    >
      <ConnectorsClient
        googleConfigured={connectors?.googleConfigured ?? false}
        githubConfigured={connectors?.githubConfigured ?? false}
        connections={connectors?.connections ?? []}
      />
    </Suspense>
  );
}
