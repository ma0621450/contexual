'use client';

import { useEffect, useState } from 'react';
import { ArrowLeftRightIcon, LogOutIcon } from 'lucide-react';
import { apiFetch } from '@/lib/api/client';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { useActiveClientSwitch } from '@/components/clients/use-active-client';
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

export function ClientWorkspaceHeader({
  activeClientId,
  organizationName,
}: {
  activeClientId: string;
  organizationName: string;
}) {
  const { busy, setActiveClient } = useActiveClientSwitch();
  const [clients, setClients] = useState<ClientRow[]>([]);

  function loadClients() {
    void apiFetch<ClientRow[]>('/clients').then((result) => {
      if (result.ok) setClients(result.data);
    });
  }

  useEffect(() => {
    loadClients();
  }, [activeClientId]);

  const active = clients.find((client) => client.id === activeClientId);
  const others = clients.filter((client) => client.id !== activeClientId);
  const name = active?.name ?? 'Client workspace';
  const modeLabel =
    active?.status === 'ARCHIVED'
      ? 'CLIENT WORKSPACE MODE · READ-ONLY'
      : 'CLIENT WORKSPACE MODE';

  return (
    <div
      role="region"
      aria-label={`${name}, ${modeLabel}`}
      className="flex min-h-[46px] shrink-0 flex-wrap items-center gap-2 rounded-[8px] bg-shell-panel px-3.5 py-2 ring-1 ring-client-accent/25"
    >
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-client-accent/20 text-xs font-medium text-shell-text">
        {name.charAt(0).toUpperCase()}
      </span>
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-shell-text">{name}</p>
        <p className="truncate text-[10px] font-medium tracking-[0.08em] text-client-accent">
          {modeLabel}
        </p>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          className="h-8 gap-1.5 rounded-[8px] border-shell-line bg-transparent px-2.5 text-xs text-shell-text shadow-none hover:bg-shell-hover hover:text-shell-text"
          onClick={() => void setActiveClient(null)}
        >
          <LogOutIcon className="size-3.5 text-shell-muted" />
          Leave Workspace
        </Button>
        <DropdownMenu
          onOpenChange={(open) => {
            if (open) loadClients();
          }}
        >
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              className="h-8 gap-1.5 rounded-[8px] px-2.5 text-xs shadow-none"
            >
              <ArrowLeftRightIcon className="size-3.5" />
              Switch Workspace
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel>Switch workspace</DropdownMenuLabel>
            <DropdownMenuItem
              onSelect={() => void setActiveClient(null)}
              className="gap-2"
            >
              <span className="truncate">{organizationName}</span>
              <span className="ml-auto text-[10px] text-muted-foreground">
                Organization
              </span>
            </DropdownMenuItem>
            {others.length > 0 ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel>Client workspaces</DropdownMenuLabel>
                {others.map((client) => (
                  <DropdownMenuItem
                    key={client.id}
                    onSelect={() => void setActiveClient(client.id)}
                    className="gap-2"
                  >
                    <span className={cn('truncate')}>
                      {client.status === 'ARCHIVED'
                        ? `${client.name} (read-only)`
                        : client.name}
                    </span>
                  </DropdownMenuItem>
                ))}
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}
