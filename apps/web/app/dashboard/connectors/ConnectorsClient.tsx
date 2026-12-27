'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  CalendarIcon,
  CheckIcon,
  GitBranchIcon,
  HardDriveIcon,
  MailIcon,
  RefreshCwIcon,
} from 'lucide-react';
import { apiFetch } from '@/lib/api/client';
import type { ConnectorConnectionStatus } from '@/lib/api/server';
import { connectGooglePluginsSchema } from '@/lib/validations/connectors';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type ConnectorsClientProps = {
  googleConfigured: boolean;
  githubConfigured?: boolean;
  connections: ConnectorConnectionStatus[];
};

type GooglePluginId = 'GOOGLE_DRIVE' | 'GOOGLE_GMAIL' | 'GOOGLE_CALENDAR';

const GOOGLE_PLUGINS: Array<{
  id: GooglePluginId;
  title: string;
  description: string;
  icon: typeof HardDriveIcon;
}> = [
  {
    id: 'GOOGLE_DRIVE',
    title: 'Drive',
    description: 'Search, read, and manage files live in chat.',
    icon: HardDriveIcon,
  },
  {
    id: 'GOOGLE_GMAIL',
    title: 'Gmail',
    description: 'Search, draft, and send mail from chat.',
    icon: MailIcon,
  },
  {
    id: 'GOOGLE_CALENDAR',
    title: 'Calendar',
    description: 'List and manage events while you chat.',
    icon: CalendarIcon,
  },
];

export function ConnectorsClient({
  googleConfigured,
  githubConfigured = false,
  connections,
}: ConnectorsClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [notice, setNotice] = useState('');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedPlugins, setSelectedPlugins] = useState<GooglePluginId[]>([
    'GOOGLE_DRIVE',
    'GOOGLE_GMAIL',
    'GOOGLE_CALENDAR',
  ]);

  useEffect(() => {
    const connected = searchParams.get('connected');
    const error = searchParams.get('error');
    if (connected) {
      setNotice(
        `Connected ${connected.replace(/,/g, ', ').replace(/_/g, ' ')}. Chat can use these apps live.`,
      );
      router.replace('/dashboard/connectors');
    } else if (error) {
      setFormError(decodeURIComponent(error));
      router.replace('/dashboard/connectors');
    }
  }, [searchParams, router]);

  const byProvider = useMemo(() => {
    const map = new Map<string, ConnectorConnectionStatus>();
    for (const connection of connections) {
      map.set(connection.provider, connection);
    }
    return map;
  }, [connections]);

  const connectedCount = GOOGLE_PLUGINS.filter(
    (plugin) => byProvider.get(plugin.id)?.status === 'ACTIVE',
  ).length;

  async function startConnect(plugins: GooglePluginId[]) {
    const parsed = connectGooglePluginsSchema.safeParse({ plugins });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Invalid selection');
      return;
    }
    setPending(`connect:${plugins.join(',')}`);
    setFormError('');
    setNotice('');
    try {
      const result = await apiFetch<{ url: string }>(
        '/connectors/google/connect',
        {
          method: 'POST',
          body: JSON.stringify(parsed.data),
        },
      );
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      window.location.href = result.data.url;
    } catch {
      setFormError('Unable to start Google connection.');
    } finally {
      setPending(null);
    }
  }

  async function startGithubConnect() {
    setPending('connect:github');
    setFormError('');
    setNotice('');
    try {
      const result = await apiFetch<{ url: string }>(
        '/connectors/github/connect',
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      window.location.href = result.data.url;
    } catch {
      setFormError('Unable to start GitHub connection.');
    } finally {
      setPending(null);
    }
  }

  async function disconnect(connection: ConnectorConnectionStatus) {
    if (
      !window.confirm(
        'Disconnect this app? Chat will lose live access until you reconnect.',
      )
    ) {
      return;
    }
    setPending(`disconnect:${connection.id}`);
    setFormError('');
    try {
      const result = await apiFetch(`/connectors/${connection.id}`, {
        method: 'DELETE',
      });
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setNotice('App disconnected.');
      router.refresh();
    } catch {
      setFormError('Unable to disconnect.');
    } finally {
      setPending(null);
    }
  }

  function togglePlugin(id: GooglePluginId) {
    setSelectedPlugins((current) =>
      current.includes(id)
        ? current.filter((plugin) => plugin !== id)
        : [...current, id],
    );
  }

  function openChooseApps() {
    const disconnected = GOOGLE_PLUGINS.filter(
      (plugin) => byProvider.get(plugin.id)?.status !== 'ACTIVE',
    ).map((plugin) => plugin.id);
    setSelectedPlugins(
      disconnected.length > 0
        ? disconnected
        : ['GOOGLE_DRIVE', 'GOOGLE_GMAIL', 'GOOGLE_CALENDAR'],
    );
    setModalOpen(true);
  }

  return (
    <div className="mx-auto w-full max-w-[1118px] px-4 pt-8 pb-10 sm:px-6">
      <div>
        <h1 className="text-[32px] leading-10 font-semibold tracking-[-1.2px] text-white sm:text-[48px] sm:leading-[56px] sm:tracking-[-1.92px]">
          Connectors
        </h1>
        <p className="mt-1 max-w-xl text-sm text-[#a1a1aa]">
          Connect personal apps so chat can use them live. Each connection stays
          private to your account.
        </p>
      </div>

      {formError ? (
        <p role="alert" className="mt-6 text-sm text-destructive">
          {formError}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mt-6 text-sm text-[#d4d4d8]">
          {notice}
        </p>
      ) : null}

      <section className="mt-10">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[18px] font-semibold text-white">Google</h2>
            <p className="mt-1 max-w-lg text-sm text-[#a1a1aa]">
              Drive, Gmail, and Calendar from your Google account.
              {connectedCount > 0
                ? ` ${connectedCount} of ${GOOGLE_PLUGINS.length} connected.`
                : null}
            </p>
          </div>
          {googleConfigured ? (
            <Button
              type="button"
              variant="ghost"
              className="h-9 text-[#a1a1aa] hover:bg-white/5 hover:text-white"
              disabled={pending !== null}
              onClick={openChooseApps}
            >
              Choose apps
            </Button>
          ) : null}
        </div>

        {!googleConfigured ? (
          <div className="mt-4 rounded-2xl border border-dashed border-white/10 bg-[#161616] px-6 py-12 text-center">
            <p className="text-sm text-[#a1a1aa]">
              Google is not configured on this server. Set{' '}
              <code className="text-xs text-[#d4d4d8]">GOOGLE_CLIENT_ID</code> and{' '}
              <code className="text-xs text-[#d4d4d8]">GOOGLE_CLIENT_SECRET</code>{' '}
              on the API, then restart.
            </p>
          </div>
        ) : (
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {GOOGLE_PLUGINS.map((plugin) => {
              const Icon = plugin.icon;
              const connection = byProvider.get(plugin.id) ?? null;
              const status = connection?.status;
              const pill =
                status === 'ACTIVE'
                  ? 'Connected'
                  : status === 'NEEDS_REAUTH'
                    ? 'Needs reconnect'
                    : 'Not connected';

              return (
                <article
                  key={plugin.id}
                  className="flex min-h-[220px] flex-col rounded-2xl border border-white/10 bg-[#161616] p-5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <span className="flex size-10 items-center justify-center rounded-full border border-white/10 bg-black/30">
                      <Icon className="size-4 text-[#a1a1aa]" />
                    </span>
                    <span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] text-[#d4d4d8]">
                      {pill}
                    </span>
                  </div>
                  <h3 className="mt-4 text-[18px] font-semibold text-white">
                    {plugin.title}
                  </h3>
                  <p className="mt-2 flex-1 text-sm leading-5 text-[#a1a1aa]">
                    {plugin.description}
                  </p>
                  {connection?.externalAccountEmail ? (
                    <p className="mt-2 text-xs text-[#8b8b93]">
                      {connection.externalAccountEmail}
                    </p>
                  ) : null}
                  {connection?.lastError ? (
                    <p className="mt-2 text-xs text-destructive">
                      {connection.lastError}
                    </p>
                  ) : null}
                  <div className="mt-4 flex flex-wrap gap-2">
                    {!connection || status === 'DISABLED' ? (
                      <Button
                        type="button"
                        className="h-9 rounded-lg bg-[#2a2a2a] px-3 text-sm text-white hover:bg-[#333333]"
                        disabled={pending !== null}
                        onClick={() => void startConnect([plugin.id])}
                      >
                        Connect
                      </Button>
                    ) : null}
                    {status === 'NEEDS_REAUTH' ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-9 text-[#a1a1aa] hover:bg-white/5 hover:text-white"
                        disabled={pending !== null}
                        onClick={() => void startConnect([plugin.id])}
                      >
                        <RefreshCwIcon className="mr-1.5 size-3.5" />
                        Reconnect
                      </Button>
                    ) : null}
                    {connection && connection.canManage ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-9 text-destructive hover:bg-destructive/10 hover:text-destructive"
                        disabled={pending === `disconnect:${connection.id}`}
                        onClick={() => void disconnect(connection)}
                      >
                        {pending === `disconnect:${connection.id}`
                          ? 'Disconnecting…'
                          : 'Disconnect'}
                      </Button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="mt-12">
        <div>
          <h2 className="text-[18px] font-semibold text-white">GitHub</h2>
          <p className="mt-1 max-w-lg text-sm text-[#a1a1aa]">
            Chat can use the GitHub tools your App install actually grants.
            Create, delete, and other admin actions need Administration
            permission. Destructive actions always require approval.
          </p>
        </div>
        {!githubConfigured ? (
          <div className="mt-4 rounded-2xl border border-dashed border-white/10 bg-[#161616] px-6 py-12 text-center">
            <p className="text-sm text-[#a1a1aa]">
              GitHub is not configured on this server. Set{' '}
              <code className="text-xs text-[#d4d4d8]">GITHUB_APP_CLIENT_ID</code>{' '}
              and{' '}
              <code className="text-xs text-[#d4d4d8]">
                GITHUB_APP_CLIENT_SECRET
              </code>{' '}
              on the API, then restart.
            </p>
          </div>
        ) : (
          <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {(() => {
              const connection = byProvider.get('GITHUB') ?? null;
              const status = connection?.status;
              const pill =
                status === 'ACTIVE'
                  ? 'Connected'
                  : status === 'NEEDS_REAUTH'
                    ? 'Needs reconnect'
                    : 'Not connected';
              return (
                <article className="flex min-h-[220px] flex-col rounded-2xl border border-white/10 bg-[#161616] p-5">
                  <div className="flex items-start justify-between gap-3">
                    <span className="flex size-10 items-center justify-center rounded-full border border-white/10 bg-black/30">
                      <GitBranchIcon className="size-4 text-[#a1a1aa]" />
                    </span>
                    <span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] text-[#d4d4d8]">
                      {pill}
                    </span>
                  </div>
                  <h3 className="mt-4 text-[18px] font-semibold text-white">
                    GitHub
                  </h3>
                  <p className="mt-2 flex-1 text-sm leading-5 text-[#a1a1aa]">
                    Live in chat, limited to the permissions granted on your
                    GitHub App install. Reconnect after changing App permissions.
                  </p>
                  {connection?.externalAccountEmail ? (
                    <p className="mt-2 text-xs text-[#8b8b93]">
                      {connection.externalAccountEmail}
                    </p>
                  ) : null}
                  {connection?.lastError ? (
                    <p className="mt-2 text-xs text-destructive">
                      {connection.lastError}
                    </p>
                  ) : null}
                  <div className="mt-4 flex flex-wrap gap-2">
                    {!connection || status === 'DISABLED' ? (
                      <Button
                        type="button"
                        className="h-9 rounded-lg bg-[#2a2a2a] px-3 text-sm text-white hover:bg-[#333333]"
                        disabled={pending !== null}
                        onClick={() => void startGithubConnect()}
                      >
                        Connect
                      </Button>
                    ) : null}
                    {status === 'NEEDS_REAUTH' ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-9 text-[#a1a1aa] hover:bg-white/5 hover:text-white"
                        disabled={pending !== null}
                        onClick={() => void startGithubConnect()}
                      >
                        <RefreshCwIcon className="mr-1.5 size-3.5" />
                        Reconnect
                      </Button>
                    ) : null}
                    {connection && connection.canManage ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-9 text-destructive hover:bg-destructive/10 hover:text-destructive"
                        disabled={pending === `disconnect:${connection.id}`}
                        onClick={() => void disconnect(connection)}
                      >
                        {pending === `disconnect:${connection.id}`
                          ? 'Disconnecting…'
                          : 'Disconnect'}
                      </Button>
                    ) : null}
                  </div>
                </article>
              );
            })()}
          </div>
        )}
      </section>

      <Dialog open={modalOpen} onOpenChange={setModalOpen}>
        <DialogContent
          className="gap-0 overflow-hidden rounded-2xl border-white/10 bg-[#161616] p-0 text-white shadow-2xl sm:max-w-[440px]"
          style={{ backgroundColor: '#161616' }}
        >
          <div className="border-b border-white/10 px-6 py-5">
            <DialogHeader>
              <DialogTitle className="text-[22px] font-semibold tracking-[-0.4px] text-white">
                Choose Google apps
              </DialogTitle>
            </DialogHeader>
            <p className="mt-2 text-sm leading-6 text-[#a1a1aa]">
              Select which Google apps to authorize with your personal account.
              You can connect one or several at once.
            </p>
          </div>

          <div className="px-6 py-4">
            <div className="flex flex-col gap-1.5 rounded-xl border border-white/10 bg-black/25 p-1.5">
              {GOOGLE_PLUGINS.map((plugin) => {
                const checked = selectedPlugins.includes(plugin.id);
                const Icon = plugin.icon;
                return (
                  <label
                    key={plugin.id}
                    className={cn(
                      'flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2.5 transition-colors',
                      checked ? 'bg-white/[0.05]' : 'hover:bg-white/[0.03]',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={checked}
                      onChange={() => togglePlugin(plugin.id)}
                    />
                    <span
                      aria-hidden="true"
                      className={cn(
                        'flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors',
                        checked
                          ? 'border-white bg-white text-[#111111]'
                          : 'border-white/25 bg-transparent',
                      )}
                    >
                      {checked ? (
                        <CheckIcon className="size-3" strokeWidth={3} />
                      ) : null}
                    </span>
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-white/10 bg-black/30">
                      <Icon className="size-3.5 text-[#a1a1aa]" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-white">
                        {plugin.title}
                      </span>
                      <span className="mt-0.5 block text-xs leading-5 text-[#8b8b93]">
                        {plugin.description}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end gap-2 border-t border-white/10 px-6 py-4">
            <Button
              type="button"
              variant="ghost"
              className="h-9 text-[#a1a1aa] hover:bg-white/5 hover:text-white"
              onClick={() => setModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              className="h-9 rounded-lg bg-white px-3 text-sm text-[#111111] hover:bg-white/90"
              disabled={selectedPlugins.length === 0 || pending !== null}
              onClick={() => {
                setModalOpen(false);
                void startConnect(selectedPlugins);
              }}
            >
              Continue with Google
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
