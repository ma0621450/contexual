'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { FolderIcon, HardDriveIcon, RefreshCwIcon } from 'lucide-react';
import { apiFetch } from '@/lib/api/client';
import type { ConnectorConnectionStatus } from '@/lib/api/server';
import {
  connectGoogleDriveSchema,
  updateConnectorFoldersSchema,
} from '@/lib/validations/connectors';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type ConnectorsClientProps = {
  isAdmin: boolean;
  googleConfigured: boolean;
  connections: ConnectorConnectionStatus[];
};

type DriveFolderOption = { id: string; name: string };

export function ConnectorsClient({
  isAdmin,
  googleConfigured,
  connections,
}: ConnectorsClientProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [notice, setNotice] = useState('');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [folderEditorId, setFolderEditorId] = useState<string | null>(null);
  const [availableFolders, setAvailableFolders] = useState<DriveFolderOption[]>(
    [],
  );
  const [selectedFolderIds, setSelectedFolderIds] = useState<string[]>([]);

  const orgConnection = useMemo(
    () =>
      connections.find(
        (connection) =>
          connection.provider === 'GOOGLE_DRIVE' &&
          connection.scope === 'ORGANIZATION',
      ) ?? null,
    [connections],
  );
  const personalConnection = useMemo(
    () =>
      connections.find(
        (connection) =>
          connection.provider === 'GOOGLE_DRIVE' &&
          connection.scope === 'USER',
      ) ?? null,
    [connections],
  );

  useEffect(() => {
    const connected = searchParams.get('connected');
    const error = searchParams.get('error');
    if (connected === 'google-drive') {
      const scope = searchParams.get('scope');
      setNotice(
        scope === 'organization'
          ? 'Google Drive connected for the organization.'
          : 'Google Drive connected for you only.',
      );
    } else if (error) {
      setFormError(decodeURIComponent(error));
    }
  }, [searchParams]);

  async function startConnect(scope: 'ORGANIZATION' | 'USER') {
    if (pending) return;
    setFormError('');
    setNotice('');
    const parsed = connectGoogleDriveSchema.safeParse({ scope });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Invalid scope');
      return;
    }
    setPending(`connect:${scope}`);
    try {
      const result = await apiFetch<{ url: string }>(
        '/connectors/google-drive/connect',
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
      setFormError('Unable to start Google Drive connection.');
    } finally {
      setPending(null);
    }
  }

  async function openFolderEditor(connection: ConnectorConnectionStatus) {
    if (pending) return;
    setFormError('');
    setNotice('');
    setPending(`folders:${connection.id}`);
    try {
      const result = await apiFetch<{ folders: DriveFolderOption[] }>(
        `/connectors/${connection.id}/folders`,
      );
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setAvailableFolders(result.data.folders ?? []);
      setSelectedFolderIds(connection.folders.map((folder) => folder.id));
      setFolderEditorId(connection.id);
    } catch {
      setFormError('Unable to load Drive folders.');
    } finally {
      setPending(null);
    }
  }

  async function saveFolders() {
    if (!folderEditorId || pending) return;
    const folders = availableFolders.filter((folder) =>
      selectedFolderIds.includes(folder.id),
    );
    const parsed = updateConnectorFoldersSchema.safeParse({ folders });
    if (!parsed.success) {
      setFormError(parsed.error.issues[0]?.message ?? 'Invalid folders');
      return;
    }
    setPending('save-folders');
    setFormError('');
    try {
      const result = await apiFetch(`/connectors/${folderEditorId}/folders`, {
        method: 'PATCH',
        body: JSON.stringify(parsed.data),
      });
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setFolderEditorId(null);
      setNotice('Folders updated. Run Sync now to import documents.');
      router.refresh();
    } catch {
      setFormError('Unable to save folder selection.');
    } finally {
      setPending(null);
    }
  }

  async function syncNow(connectionId: string) {
    if (pending) return;
    setFormError('');
    setNotice('');
    setPending(`sync:${connectionId}`);
    try {
      const result = await apiFetch(`/connectors/${connectionId}/sync`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setNotice('Sync queued. Files will appear in the library when ready.');
      router.refresh();
    } catch {
      setFormError('Unable to start sync.');
    } finally {
      setPending(null);
    }
  }

  async function disconnect(connectionId: string) {
    if (pending) return;
    if (
      !window.confirm(
        'Disconnect this Google Drive link and remove its synced files from the library?',
      )
    ) {
      return;
    }
    setFormError('');
    setNotice('');
    setPending(`disconnect:${connectionId}`);
    try {
      const result = await apiFetch(`/connectors/${connectionId}`, {
        method: 'DELETE',
      });
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setNotice('Google Drive disconnected.');
      router.refresh();
    } catch {
      setFormError('Unable to disconnect Google Drive.');
    } finally {
      setPending(null);
    }
  }

  function toggleFolder(folderId: string) {
    setSelectedFolderIds((current) =>
      current.includes(folderId)
        ? current.filter((id) => id !== folderId)
        : [...current, folderId],
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-8">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold tracking-tight">Connectors</h1>
        <p className="text-sm text-muted-foreground">
          Link Google Drive so selected folders stay searchable in chat without
          manual uploads. Organization links are shared; personal links stay
          private to you.
        </p>
      </header>

      {!googleConfigured ? (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          Google Drive is not configured on this server. Set{' '}
          <code>GOOGLE_CLIENT_ID</code>, <code>GOOGLE_CLIENT_SECRET</code>, and{' '}
          <code>GOOGLE_OAUTH_REDIRECT_URI</code> on the API.
        </p>
      ) : null}

      {notice ? (
        <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm">
          {notice}
        </p>
      ) : null}
      {formError ? (
        <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {formError}
        </p>
      ) : null}

      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <HardDriveIcon className="h-5 w-5" />
          <h2 className="text-lg font-medium">Google Drive</h2>
        </div>

        <ConnectionCard
          title="Organization"
          description="Shared with every member. Only admins can connect or manage."
          connection={orgConnection}
          canConnect={isAdmin && googleConfigured && !orgConnection}
          pending={pending}
          onConnect={() => startConnect('ORGANIZATION')}
          onFolders={
            orgConnection?.canManage
              ? () => openFolderEditor(orgConnection)
              : undefined
          }
          onSync={
            orgConnection?.canManage
              ? () => syncNow(orgConnection.id)
              : undefined
          }
          onDisconnect={
            orgConnection?.canManage
              ? () => disconnect(orgConnection.id)
              : undefined
          }
        />

        <ConnectionCard
          title="Personal"
          description="Only you can search these files, even if you are an org owner."
          connection={personalConnection}
          canConnect={googleConfigured && !personalConnection}
          pending={pending}
          onConnect={() => startConnect('USER')}
          onFolders={
            personalConnection?.canManage
              ? () => openFolderEditor(personalConnection)
              : undefined
          }
          onSync={
            personalConnection?.canManage
              ? () => syncNow(personalConnection.id)
              : undefined
          }
          onDisconnect={
            personalConnection?.canManage
              ? () => disconnect(personalConnection.id)
              : undefined
          }
        />
      </section>

      <Dialog
        open={Boolean(folderEditorId)}
        onOpenChange={(open) => {
          if (!open) setFolderEditorId(null);
        }}
      >
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Select Drive folders</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            Only files directly inside the selected folders are synced (not
            nested subfolders in v1).
          </p>
          <div className="mt-3 max-h-80 space-y-2 overflow-y-auto">
            {availableFolders.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No folders found in this Google account.
              </p>
            ) : (
              availableFolders.map((folder) => {
                const checked = selectedFolderIds.includes(folder.id);
                return (
                  <label
                    key={folder.id}
                    className="flex cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-sm"
                  >
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={checked}
                      onChange={() => toggleFolder(folder.id)}
                    />
                    <span className="flex items-center gap-2">
                      <FolderIcon className="h-4 w-4 shrink-0" />
                      {folder.name}
                    </span>
                  </label>
                );
              })
            )}
          </div>
          <div className="mt-4 flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setFolderEditorId(null)}
              disabled={pending === 'save-folders'}
            >
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => void saveFolders()}
              disabled={pending === 'save-folders'}
            >
              {pending === 'save-folders' ? 'Saving…' : 'Save folders'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ConnectionCard({
  title,
  description,
  connection,
  canConnect,
  pending,
  onConnect,
  onFolders,
  onSync,
  onDisconnect,
}: {
  title: string;
  description: string;
  connection: ConnectorConnectionStatus | null;
  canConnect: boolean;
  pending: string | null;
  onConnect: () => void;
  onFolders?: () => void;
  onSync?: () => void;
  onDisconnect?: () => void;
}) {
  return (
    <div className="rounded-lg border px-4 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="font-medium">{title}</h3>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        {canConnect ? (
          <Button
            type="button"
            size="sm"
            onClick={onConnect}
            disabled={Boolean(pending)}
          >
            Connect
          </Button>
        ) : null}
      </div>

      {connection ? (
        <div className="mt-4 space-y-3 border-t pt-3 text-sm">
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
            <span>
              Status:{' '}
              <span className="text-foreground">{connection.status}</span>
            </span>
            {connection.externalAccountEmail ? (
              <span>{connection.externalAccountEmail}</span>
            ) : null}
            {connection.pendingSync ? <span>Sync in progress…</span> : null}
          </div>
          <p className="text-muted-foreground">
            Folders:{' '}
            {connection.folders.length
              ? connection.folders.map((folder) => folder.name).join(', ')
              : 'None selected'}
          </p>
          {connection.lastSyncedAt ? (
            <p className="text-muted-foreground">
              Last synced {new Date(connection.lastSyncedAt).toLocaleString()}
            </p>
          ) : null}
          {connection.lastError ? (
            <p className="text-destructive">{connection.lastError}</p>
          ) : null}
          {connection.canManage ? (
            <div className="flex flex-wrap gap-2">
              {onFolders ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onFolders}
                  disabled={Boolean(pending)}
                >
                  <FolderIcon className="mr-1 h-4 w-4" />
                  Folders
                </Button>
              ) : null}
              {onSync ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onSync}
                  disabled={Boolean(pending) || connection.folders.length === 0}
                >
                  <RefreshCwIcon className="mr-1 h-4 w-4" />
                  Sync now
                </Button>
              ) : null}
              {onDisconnect ? (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={onDisconnect}
                  disabled={Boolean(pending)}
                >
                  Disconnect
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">Not connected.</p>
      )}
    </div>
  );
}
