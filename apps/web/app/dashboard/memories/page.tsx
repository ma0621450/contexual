import { redirect } from 'next/navigation';
import { getClient, getCurrentUser, getMemories, getMemoryPreferences } from '@/lib/api/server';
import { MemoriesClient } from './MemoriesClient';

export default async function MemoriesPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!user.activeOrganizationId) redirect('/onboarding');

  const [memories, preferences, activeClient] = await Promise.all([
    getMemories(),
    getMemoryPreferences(),
    user.activeClientId ? getClient(user.activeClientId) : Promise.resolve(null),
  ]);
  return (
    <MemoriesClient
      key={user.activeClientId ?? 'organization'}
      initialMemories={memories}
      initialPreferences={preferences}
      isAdmin={user.role === 'ADMIN'}
      readOnly={activeClient?.status === 'ARCHIVED'}
    />
  );
}
