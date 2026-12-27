import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getCurrentUser } from '@/lib/api/server';
import { ApprovalsClient } from './ApprovalsClient';

export default async function ApprovalsPage() {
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

  return (
    <Suspense
      fallback={
        <div className="mx-auto w-full max-w-[1118px] px-4 pt-8 pb-10 text-sm text-[#a1a1aa] sm:px-6">
          Loading approvals…
        </div>
      }
    >
      <ApprovalsClient />
    </Suspense>
  );
}
