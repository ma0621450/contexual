'use client';

import { useEffect, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { CheckIcon, ChevronsUpDownIcon } from 'lucide-react';
import { apiFetch } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

type ClientRow = {
  id: string;
  name: string;
  status: 'ACTIVE' | 'ARCHIVED';
};

export function ClientSwitcher({
  activeClientId,
  compact = false,
}: {
  activeClientId: string | null;
  compact?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [clients, setClients] = useState<ClientRow[]>([]);
  const [busy, setBusy] = useState(false);

  function loadClients() {
    void apiFetch<ClientRow[]>('/clients').then((result) => {
      if (result.ok) setClients(result.data);
    });
  }

  useEffect(() => {
    loadClients();
  }, [activeClientId]);

  const active = clients.find((client) => client.id === activeClientId);
  const activeClients = clients.filter((client) => client.status === 'ACTIVE');
  const archived = clients.filter((client) => client.status === 'ARCHIVED');
  const label = busy
    ? 'Switching…'
    : active
      ? active.status === 'ARCHIVED'
        ? `${active.name} (read-only)`
        : active.name
      : 'Organization workspace';

  async function choose(clientId: string | null) {
    if (clientId === activeClientId) return;
    setBusy(true);
    const result = await apiFetch('/clients/active', {
      method: 'POST',
      body: JSON.stringify({ clientId }),
    });
    setBusy(false);
    if (result.ok) {
      if (/^\/dashboard\/chat\/.+/.test(pathname)) {
        router.push('/dashboard/chat');
        return;
      }
      router.refresh();
    }
  }

  return (
    <DropdownMenu onOpenChange={(open) => { if (open) loadClients(); }}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          disabled={busy}
          aria-label="Switch client workspace"
          title={label}
          className={cn(
            'h-auto text-shell-text hover:bg-shell-hover hover:text-shell-text focus-visible:ring-2 focus-visible:ring-white/40',
            compact
              ? 'size-10 justify-center rounded-[10px] px-0'
              : 'mb-2 w-full justify-between gap-2 rounded-[10px] px-2 py-2 text-left',
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-shell-active text-xs font-medium">
              {(active?.name ?? 'O').charAt(0).toUpperCase()}
            </span>
            {compact ? null : (
              <span className="truncate text-sm font-medium">{label}</span>
            )}
          </span>
          {compact ? null : (
            <ChevronsUpDownIcon className="size-4 shrink-0 text-shell-muted" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Workspace</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => void choose(null)} className="gap-2">
          <span className="truncate">Organization workspace</span>
          <CheckIcon
            className={cn('ml-auto size-4', activeClientId ? 'opacity-0' : 'opacity-100')}
          />
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Clients</DropdownMenuLabel>
        {activeClients.length === 0 ? (
          <DropdownMenuItem disabled>No active clients</DropdownMenuItem>
        ) : (
          activeClients.map((client) => (
            <DropdownMenuItem
              key={client.id}
              onSelect={() => void choose(client.id)}
              className="gap-2"
            >
              <span className="truncate">{client.name}</span>
              <CheckIcon
                className={cn(
                  'ml-auto size-4',
                  client.id === activeClientId ? 'opacity-100' : 'opacity-0',
                )}
              />
            </DropdownMenuItem>
          ))
        )}
        {archived.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Archived</DropdownMenuLabel>
            {archived.map((client) => (
              <DropdownMenuItem
                key={client.id}
                onSelect={() => void choose(client.id)}
                className="gap-2"
              >
                <span className="truncate">{client.name} (read-only)</span>
                <CheckIcon
                  className={cn(
                    'ml-auto size-4 shrink-0',
                    client.id === activeClientId ? 'opacity-100' : 'opacity-0',
                  )}
                />
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
