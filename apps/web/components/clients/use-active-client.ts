'use client';

import { useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api/client';

export function useActiveClientSwitch() {
  const router = useRouter();
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);

  async function setActiveClient(
    clientId: string | null,
    options?: { openChat?: boolean },
  ) {
    setBusy(true);
    const result = await apiFetch('/clients/active', {
      method: 'POST',
      body: JSON.stringify({ clientId }),
    });
    setBusy(false);
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    if (options?.openChat || /^\/dashboard\/chat\/.+/.test(pathname)) {
      router.push('/dashboard/chat');
      router.refresh();
      return true;
    }
    router.refresh();
    return true;
  }

  return { busy, setActiveClient };
}
