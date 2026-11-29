import { redirect } from 'next/navigation';
import {
  getCurrentUser,
  getRetentionSettings,
  getSharingSettings,
} from '@/lib/api/server';
import { SettingsClient } from './SettingsClient';

export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!user.emailVerifiedAt) redirect('/verify-email');

  const sharing = user.activeOrganizationId
    ? await getSharingSettings()
    : null;
  const retention = user.activeOrganizationId
    ? await getRetentionSettings()
    : null;

  return (
    <SettingsClient
      name={user.name}
      email={user.email}
      hasAvatar={Boolean(user.hasAvatar)}
      isAdmin={user.role === 'ADMIN'}
      sharing={sharing}
      retention={retention}
    />
  );
}
