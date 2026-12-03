import { redirect } from 'next/navigation';
import {
  getCurrentUser,
  getOrganizationDomains,
  getRetentionSettings,
  getSharingSettings,
} from '@/lib/api/server';
import { organizationMfaAction } from '@/lib/auth/organization-mfa';
import { SettingsClient } from './SettingsClient';

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{
    mfaGoogle?: string;
    passwordGoogle?: string;
    mfaAction?: string;
  }>;
}) {
  const params = await searchParams;
  const user = await getCurrentUser();
  if (!user) redirect('/login');
  if (!user.emailVerifiedAt) redirect('/verify-email');

  const sharing = user.activeOrganizationId
    ? await getSharingSettings()
    : null;
  const retention = user.activeOrganizationId
    ? await getRetentionSettings()
    : null;

  const isAdmin = user.role === 'ADMIN';
  const domains =
    isAdmin && user.activeOrganizationId ? await getOrganizationDomains() : [];

  return (
    <SettingsClient
      name={user.name}
      email={user.email}
      hasAvatar={Boolean(user.hasAvatar)}
      isAdmin={isAdmin}
      sharing={sharing}
      retention={retention}
      authenticatorConfirmed={user.authenticatorConfirmed}
      mfaReauthentication={user.mfaReauthentication}
      googleReauthState={params.mfaGoogle}
      passwordSetupAvailable={user.passwordSetupAvailable}
      passwordGoogleState={params.passwordGoogle}
      mfaAction={organizationMfaAction(params.mfaAction)}
      domains={domains}
      domainAccess
    />
  );
}
