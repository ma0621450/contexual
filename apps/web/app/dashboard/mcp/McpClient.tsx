'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { PlugIcon, PlusIcon, RefreshCwIcon } from 'lucide-react';
import { apiFetch } from '@/lib/api/client';
import type { McpServerStatus } from '@/lib/api/server';
import {
  createMcpServerSchema,
  updateMcpServerSchema,
} from '@/lib/validations/mcp';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type McpClientProps = {
  isAdmin: boolean;
  servers: McpServerStatus[];
};

type EditorMode = 'create' | 'edit' | null;

function parseHeadersText(raw: string): Record<string, string> | undefined {
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return undefined;

  const headers: Record<string, string> = {};
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx <= 0) {
      throw new Error(
        'Headers must be one per line as Name: value (for example Authorization: Bearer …)',
      );
    }
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!key) {
      throw new Error('Each header needs a name before the colon');
    }
    headers[key] = value;
  }
  return headers;
}

export function McpClient({ isAdmin, servers }: McpClientProps) {
  const router = useRouter();
  const [editorMode, setEditorMode] = useState<EditorMode>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [headersText, setHeadersText] = useState('');
  const [clearHeaders, setClearHeaders] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [fieldError, setFieldError] = useState('');
  const [formError, setFormError] = useState('');
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState<string | null>(null);

  const activeServer = useMemo(
    () => servers.find((server) => server.id === activeId) ?? null,
    [activeId, servers],
  );

  function openCreate() {
    setEditorMode('create');
    setActiveId(null);
    setName('');
    setUrl('');
    setHeadersText('');
    setClearHeaders(false);
    setEnabled(true);
    setFieldError('');
    setFormError('');
    setNotice('');
  }

  function openEdit(server: McpServerStatus) {
    setEditorMode('edit');
    setActiveId(server.id);
    setName(server.name);
    setUrl(server.url);
    setHeadersText('');
    setClearHeaders(false);
    setEnabled(server.enabled);
    setFieldError('');
    setFormError('');
    setNotice('');
  }

  function closeEditor() {
    setEditorMode(null);
    setActiveId(null);
    setName('');
    setUrl('');
    setHeadersText('');
    setClearHeaders(false);
    setFieldError('');
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!editorMode || pending) return;

    setFieldError('');
    setFormError('');
    setNotice('');

    let headers: Record<string, string> | undefined;
    try {
      headers = parseHeadersText(headersText);
    } catch (error) {
      setFieldError(
        error instanceof Error ? error.message : 'Invalid headers',
      );
      return;
    }

    if (editorMode === 'create') {
      const parsed = createMcpServerSchema.safeParse({
        name,
        url,
        headers,
        enabled,
      });
      if (!parsed.success) {
        setFieldError(parsed.error.issues[0]?.message ?? 'Invalid input');
        return;
      }

      setPending('save');
      try {
        const result = await apiFetch('/organizations/mcp-servers', {
          method: 'POST',
          body: JSON.stringify(parsed.data),
        });
        if (!result.ok) {
          setFormError(result.error);
          return;
        }
        closeEditor();
        setNotice('MCP server connected. Chat can use its tools.');
        router.refresh();
      } catch {
        setFormError('Unable to connect MCP server. Check your connection.');
      } finally {
        setPending(null);
      }
      return;
    }

    if (!activeId) return;
    const payload: {
      name: string;
      url: string;
      enabled: boolean;
      headers?: Record<string, string> | null;
    } = { name, url, enabled };
    if (clearHeaders) {
      payload.headers = null;
    } else if (headers) {
      payload.headers = headers;
    }

    const parsed = updateMcpServerSchema.safeParse(payload);
    if (!parsed.success) {
      setFieldError(parsed.error.issues[0]?.message ?? 'Invalid input');
      return;
    }

    setPending('save');
    try {
      const result = await apiFetch(`/organizations/mcp-servers/${activeId}`, {
        method: 'PATCH',
        body: JSON.stringify(parsed.data),
      });
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      closeEditor();
      setNotice('MCP server updated.');
      router.refresh();
    } catch {
      setFormError('Unable to update MCP server. Check your connection.');
    } finally {
      setPending(null);
    }
  }

  async function handleTest(serverId: string) {
    if (pending) return;
    setFormError('');
    setNotice('');
    setPending(`test:${serverId}`);
    try {
      const result = await apiFetch(
        `/organizations/mcp-servers/${serverId}/test`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      const data = result.data as { tools?: { name: string }[] } | undefined;
      const count = data?.tools?.length ?? 0;
      setNotice(
        count
          ? `Connection ok — discovered ${count} tool${count === 1 ? '' : 's'}.`
          : 'Connection ok — no tools advertised.',
      );
      router.refresh();
    } catch {
      setFormError('Unable to test MCP server. Check your connection.');
    } finally {
      setPending(null);
    }
  }

  async function handleDisconnect(serverId: string) {
    if (pending) return;
    setFormError('');
    setNotice('');
    setPending(`disconnect:${serverId}`);
    try {
      const result = await apiFetch(`/organizations/mcp-servers/${serverId}`, {
        method: 'DELETE',
      });
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      if (activeId === serverId) closeEditor();
      setNotice('MCP server disconnected.');
      router.refresh();
    } catch {
      setFormError('Unable to disconnect MCP server. Check your connection.');
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1118px] px-4 pt-8 pb-10 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[32px] leading-10 font-semibold tracking-[-1.2px] text-white sm:text-[48px] sm:leading-[56px] sm:tracking-[-1.92px]">
            MCP servers
          </h1>
          <p className="mt-1 max-w-xl text-sm text-[#a1a1aa]">
            Connect Model Context Protocol servers so chat can use external
            tools and data sources without custom integrations.
          </p>
        </div>
        {isAdmin ? (
          <Button
            type="button"
            onClick={openCreate}
            disabled={Boolean(pending)}
            className="h-9 rounded-lg bg-[#2a2a2a] px-3 text-sm text-white hover:bg-[#333333]"
          >
            <PlusIcon />
            Add server
          </Button>
        ) : null}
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
      {!isAdmin ? (
        <p className="mt-6 text-sm text-[#a1a1aa]">
          Only organization admins can manage MCP servers.
        </p>
      ) : null}

      {servers.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-dashed border-white/10 bg-[#161616] px-6 py-12 text-center">
          <p className="text-sm text-[#a1a1aa]">
            No MCP servers connected yet.
            {isAdmin
              ? ' Add a remote Streamable HTTP or SSE endpoint to get started.'
              : ' Ask an admin to connect one.'}
          </p>
        </div>
      ) : (
        <div className="mt-8 grid gap-4 sm:grid-cols-2">
          {servers.map((server) => (
            <article
              key={server.id}
              className="flex min-h-[200px] flex-col rounded-2xl border border-white/10 bg-[#161616] p-5"
            >
              <div className="flex items-start justify-between gap-3">
                <span className="flex size-10 items-center justify-center rounded-full border border-white/10 bg-black/30">
                  <PlugIcon className="size-5 text-[#a1a1aa]" />
                </span>
                <span className="rounded-full bg-white/10 px-2.5 py-1 text-[11px] text-[#d4d4d8]">
                  {server.enabled ? 'Enabled' : 'Disabled'}
                </span>
              </div>
              <h2 className="mt-4 text-[18px] font-semibold text-white">
                {server.name}
              </h2>
              <p className="mt-2 break-all text-sm leading-5 text-[#a1a1aa]">
                {server.url}
              </p>
              {typeof server.toolCount === 'number' ? (
                <p className="mt-2 text-xs text-[#8b8b93]">
                  {server.toolCount} cached tool
                  {server.toolCount === 1 ? '' : 's'}
                  {server.tools && server.tools.length > 0
                    ? `: ${server.tools
                        .slice(0, 4)
                        .map((tool) => tool.name)
                        .join(', ')}${
                        server.tools.length > 4
                          ? ` +${server.tools.length - 4} more`
                          : ''
                      }`
                    : ''}
                </p>
              ) : null}
              {server.hasHeaders ? (
                <p className="mt-2 text-xs text-[#8b8b93]">
                  Custom headers stored encrypted
                </p>
              ) : null}
              {server.lastError ? (
                <p className="mt-2 text-xs text-destructive">{server.lastError}</p>
              ) : null}
              {isAdmin ? (
                <div className="mt-4 flex flex-wrap gap-2">
                  <Button
                    type="button"
                    onClick={() => openEdit(server)}
                    disabled={Boolean(pending)}
                    className="h-9 rounded-lg bg-[#2a2a2a] px-3 text-sm text-white hover:bg-[#333333]"
                  >
                    Manage
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => void handleTest(server.id)}
                    disabled={pending === `test:${server.id}`}
                    className="h-9 text-[#a1a1aa] hover:bg-white/5 hover:text-white"
                  >
                    <RefreshCwIcon />
                    {pending === `test:${server.id}` ? 'Testing…' : 'Test'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => void handleDisconnect(server.id)}
                    disabled={pending === `disconnect:${server.id}`}
                    className="h-9 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  >
                    {pending === `disconnect:${server.id}`
                      ? 'Disconnecting…'
                      : 'Disconnect'}
                  </Button>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}

      <Dialog
        open={editorMode !== null}
        onOpenChange={(open) => {
          if (!open && !pending) closeEditor();
        }}
      >
        <DialogContent
          className="gap-5 rounded-2xl border-white/10 bg-[#161616] p-6 text-white shadow-2xl sm:max-w-[480px]"
          style={{ backgroundColor: '#161616' }}
        >
          <DialogHeader className="pr-8">
            <DialogTitle className="text-[22px] font-semibold tracking-[-0.4px] text-white">
              {editorMode === 'edit' ? 'Edit MCP server' : 'Add MCP server'}
            </DialogTitle>
          </DialogHeader>
          <p className="-mt-2 text-sm leading-6 text-[#a1a1aa]">
            Use a remote MCP endpoint. We try Streamable HTTP first, then fall
            back to SSE.
          </p>
          <form onSubmit={handleSubmit} className="mt-2 space-y-4">
            <div className="space-y-2">
              <Label htmlFor="mcp-name" className="text-[#d4d4d8]">
                Name
              </Label>
              <Input
                id="mcp-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Docs search"
                className="border-white/10 bg-black/30 text-white"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mcp-url" className="text-[#d4d4d8]">
                Server URL
              </Label>
              <Input
                id="mcp-url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://mcp.example.com/sse"
                className="border-white/10 bg-black/30 text-white"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="mcp-headers" className="text-[#d4d4d8]">
                Headers (optional)
              </Label>
              <textarea
                id="mcp-headers"
                value={headersText}
                onChange={(event) => setHeadersText(event.target.value)}
                rows={3}
                placeholder={'Authorization: Bearer …\nX-Api-Key: …'}
                className="w-full rounded-md border border-white/10 bg-black/30 px-3 py-2 text-sm text-white placeholder:text-[#71717a]"
              />
              <p className="text-xs text-[#8b8b93]">
                One header per line as Name: value. Secrets are stored
                encrypted.
              </p>
              {editorMode === 'edit' && activeServer?.hasHeaders ? (
                <label className="flex items-center gap-2 text-sm text-[#a1a1aa]">
                  <input
                    type="checkbox"
                    checked={clearHeaders}
                    onChange={(event) => setClearHeaders(event.target.checked)}
                  />
                  Clear stored headers
                </label>
              ) : null}
            </div>
            <label className="flex items-center gap-2 text-sm text-[#a1a1aa]">
              <input
                type="checkbox"
                checked={enabled}
                onChange={(event) => setEnabled(event.target.checked)}
              />
              Enable for chat
            </label>
            {fieldError ? (
              <p role="alert" className="text-sm text-destructive">
                {fieldError}
              </p>
            ) : null}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={closeEditor}
                disabled={Boolean(pending)}
                className="h-9 text-[#a1a1aa] hover:bg-white/5 hover:text-white"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={pending === 'save'}
                className="h-9 rounded-lg bg-[#2a2a2a] px-3 text-sm text-white hover:bg-[#333333]"
              >
                {pending === 'save'
                  ? 'Saving…'
                  : editorMode === 'edit'
                    ? 'Save'
                    : 'Connect'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
