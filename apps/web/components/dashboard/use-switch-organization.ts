'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api/client';
import {
  requiresFreshMfaLogin,
  sessionDestination,
  type MfaLoginResponse,
} from '@/lib/auth/mfa';

export function useSwitchOrganization() {
  const router = useRouter();
  const [switching, setSwitching] = useState(false);

  async function switchOrganization(organizationId: string, currentId: string) {
    if (organizationId === currentId || switching) return;
    setSwitching(true);
    const result = await apiFetch<MfaLoginResponse>(
      '/onboarding/switch-organization',
      {
        method: 'POST',
        body: JSON.stringify({ organizationId }),
      },
    );

    if (result.ok) {
      const destination = sessionDestination(result.data);
      router.push(destination);
      if (result.data.requiresMfa) return false;
      router.refresh();
      return true;
    }
    if (requiresFreshMfaLogin(result)) {
      toast.error('Sign in again to verify your authenticator for that workspace.');
      router.push('/login?from=%2Fdashboard');
      return false;
    }
    toast.error(result.error);
    setSwitching(false);
    return false;
  }

  return { switching, switchOrganization };
}
