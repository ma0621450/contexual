'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { apiFetch } from '@/lib/api/client';
import { useActiveClientSwitch } from '@/components/clients/use-active-client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { clientActionClass, clientFieldClass, clientPageClass, clientTitleClass } from '@/components/clients/format';
import type { ClientListRow } from '@/components/clients/types';

export function ClientsHome({
  isAdmin,
  activeClientId,
}: {
  isAdmin: boolean;
  activeClientId: string | null;
}) {
  const router = useRouter();
  const { busy, setActiveClient } = useActiveClientSwitch();
  const [clients, setClients] = useState<ClientListRow[]>([]);
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [referenceCode, setReferenceCode] = useState('');
  const [creating, setCreating] = useState(false);

  async function load(nextQuery = query, nextStatus = status) {
    setLoading(true);
    setError('');
    const params = new URLSearchParams();
    if (nextQuery.trim()) params.set('q', nextQuery.trim());
    if (nextStatus !== 'ALL') params.set('status', nextStatus);
    const result = await apiFetch<ClientListRow[]>(`/clients?${params.toString()}`);
    setLoading(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setClients(result.data);
  }

  useEffect(() => {
    let cancelled = false;
    void apiFetch<ClientListRow[]>('/clients').then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setClients(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function createClient() {
    setCreating(true);
    const result = await apiFetch<ClientListRow>('/clients', {
      method: 'POST',
      body: JSON.stringify({
        name,
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(referenceCode.trim() ? { referenceCode: referenceCode.trim() } : {}),
      }),
    });
    setCreating(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    toast.success(`${result.data.name} created`);
    setCreateOpen(false);
    setName('');
    setDescription('');
    setReferenceCode('');
    await load();
  }

  return (
    <div className={clientPageClass}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className={clientTitleClass}>Clients</h1>
          <p className="mt-1 max-w-xl text-[16px] leading-7 text-[#a1a1aa]">
            Open a client workspace you can access. Each workspace keeps its own chats, files, and brand.
          </p>
        </div>
        {isAdmin ? (
          <Button type="button" className={clientActionClass} onClick={() => setCreateOpen(true)}>
            Create client
          </Button>
        ) : null}
      </div>

      <form
        className="mt-6 flex flex-col gap-2 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault();
          void load();
        }}
      >
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search clients"
          aria-label="Search clients"
          className={`sm:max-w-xs ${clientFieldClass}`}
        />
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger aria-label="Status" className={`sm:w-44 ${clientFieldClass}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All statuses</SelectItem>
            <SelectItem value="ACTIVE">Active</SelectItem>
            <SelectItem value="ARCHIVED">Archived</SelectItem>
          </SelectContent>
        </Select>
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>

      {error ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="mt-6 overflow-hidden rounded-xl border border-white/10">
        {loading ? (
          <div className="space-y-3 p-4">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-2/3" />
          </div>
        ) : clients.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <p className="text-sm font-medium text-white">No clients match this view</p>
            <p className="mt-1 text-sm text-[#a1a1aa]">
              {isAdmin
                ? 'Create a client to keep its chats, files, and brand separate.'
                : 'Clients appear here after an admin or manager gives you access.'}
            </p>
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="border-white/10 hover:bg-transparent">
                <TableHead>Client</TableHead>
                <TableHead>Reference</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Updated</TableHead>
                <TableHead className="text-right">Workspace</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {clients.map((client) => (
                <TableRow key={client.id} className="border-white/10">
                  <TableCell>
                    <Link
                      href={`/dashboard/clients/${client.id}`}
                      className="font-medium text-white hover:underline"
                    >
                      {client.name}
                    </Link>
                    {client.description ? (
                      <p className="mt-1 max-w-md truncate text-xs text-[#a1a1aa]">
                        {client.description}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-[#a1a1aa]">
                    {client.referenceCode || '—'}
                  </TableCell>
                  <TableCell>
                    <Badge variant={client.status === 'ACTIVE' ? 'success' : 'secondary'}>
                      {client.status === 'ACTIVE' ? 'Active' : 'Archived'}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-[#a1a1aa]">
                    {new Date(client.updatedAt).toLocaleDateString('en-US')}
                  </TableCell>
                  <TableCell className="text-right">
                    {client.id === activeClientId ? (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => router.push('/dashboard/chat')}
                      >
                        Current workspace
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        className={clientActionClass}
                        disabled={busy}
                        aria-label={`Open workspace ${client.name}`}
                        onClick={() =>
                          void setActiveClient(client.id, { openChat: true })
                        }
                      >
                        Open workspace
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create client</DialogTitle>
            <DialogDescription>
              The client stays in this organization. You become its manager.
            </DialogDescription>
          </DialogHeader>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void createClient();
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="client-name">Client name</Label>
              <Input
                id="client-name"
                aria-label="Client name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={120}
                required
                className={clientFieldClass}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="client-description">Description</Label>
              <Textarea
                id="client-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={2000}
                className={clientFieldClass}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="client-reference">Reference code</Label>
              <Input
                id="client-reference"
                value={referenceCode}
                onChange={(event) => setReferenceCode(event.target.value)}
                maxLength={64}
                className={clientFieldClass}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" className={clientActionClass} disabled={creating || name.trim().length === 0}>
                {creating ? 'Creating…' : 'Create'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
