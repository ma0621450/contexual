import { redirect } from 'next/navigation';
import { getCurrentUser, getMcpServers } from '@/lib/api/server';
import { McpClient } from './McpClient';

export default async function McpPage() {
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

  const servers = await getMcpServers();

  return (
    <McpClient
      isAdmin={user.role === 'ADMIN'}
      servers={servers?.servers ?? []}
    />
  );
}
