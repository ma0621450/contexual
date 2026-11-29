import { redirect } from 'next/navigation';
import { getCurrentUser, getMemories, getMemoryPreferences } from '@/lib/api/server';
import { MemoriesClient } from './MemoriesClient';

export default async function MemoriesPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!user.activeOrganizationId) redirect('/onboarding');

  const [memories, preferences] = await Promise.all([
    getMemories(),
    getMemoryPreferences(),
  ]);
  return (
    <MemoriesClient
      initialMemories={memories}
      initialPreferences={preferences}
      isAdmin={user.role === 'ADMIN'}
    />
  );
}
