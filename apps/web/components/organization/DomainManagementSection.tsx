'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

export type OrganizationDomainView = {
  id: string;
  domain: string;
  status: 'PENDING' | 'VERIFIED';
  joinEnabled: boolean;
  challengeHost: string;
  challengeRecord: string;
  challengeExpiresAt: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  createdAt: string;
};

type Props = {
  domains: OrganizationDomainView[];
};

type DialogRequest =
  | { kind: 'remove'; id: string }
  | { kind: 'regenerate'; id: string }
  | { kind: 'disable'; id: string };

function domainResultMessage(key: string, domain: OrganizationDomainView): string {
  if (key.startsWith('recheck-') && domain.status !== 'VERIFIED') {
    return `${domain.domain} no longer matches DNS. Requests are off until you publish the new TXT record and verify again.`;
  }
  if (domain.status === 'VERIFIED') {
    return domain.joinEnabled
      ? `${domain.domain} is verified and requests are on.`
      : `${domain.domain} is verified. Turn on requests when you are ready.`;
  }
  return 'DNS record updated.';
}

function isDomainView(
  value: OrganizationDomainView | { ok: true },
): value is OrganizationDomainView {
  return 'domain' in value;
}

function busyLabel(pending: string | null, key: string, idle: string, busy: string) {
  return pending === key ? busy : idle;
}

export function DomainManagementSection({ domains: initialDomains }: Props) {
  const router = useRouter();
  const [domains, setDomains] = useState(initialDomains);
  const [domainInput, setDomainInput] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [cardError, setCardError] = useState<{ id: string; text: string } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogRequest | null>(null);
  const [openDns, setOpenDns] = useState<Record<string, boolean>>({});
  const [copied, setCopied] = useState<{ id: string; field: 'host' | 'value' } | null>(null);

  const dialogDomain = domains.find((domain) => domain.id === dialog?.id) ?? null;

  function replaceDomain(next: OrganizationDomainView) {
    setDomains((current) => {
      const exists = current.some((domain) => domain.id === next.id);
      if (!exists) return [...current, next];
      return current.map((domain) => (domain.id === next.id ? next : domain));
    });
  }

  async function addDomain() {
    const domain = domainInput.trim();
    if (!domain || domain.includes('@') || /\s/.test(domain)) {
      setError('Enter a domain such as company.com, without an email address.');
      return;
    }
    if (pending !== null) return;
    setPending('add');
    setError('');
    setMessage('');
    setCardError(null);
    const result = await apiFetch<OrganizationDomainView>('/organizations/domains', {
      method: 'POST',
      body: JSON.stringify({ domain }),
    });
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    replaceDomain(result.data);
    setDomainInput('');
    setMessage(`Added ${result.data.domain}. Publish the TXT record, then verify it.`);
    router.refresh();
  }

  async function run(
    key: string,
    path: string,
    method: 'POST' | 'PATCH' | 'DELETE',
    body?: unknown,
  ) {
    if (pending !== null) return;
    setPending(key);
    setError('');
    setMessage('');
    setCardError(null);
    const result = await apiFetch<OrganizationDomainView | { ok: true }>(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    setPending(null);
    if (!result.ok) {
      if (key.startsWith('verify-')) {
        setCardError({ id: key.slice('verify-'.length), text: result.error });
      } else {
        setError(result.error);
      }
      return;
    }
    if (method === 'DELETE') {
      const id = key.slice('remove-'.length);
      setDomains((current) => current.filter((domain) => domain.id !== id));
      setOpenDns((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      setMessage('Domain removed. Existing members stay in the workspace.');
    } else if (isDomainView(result.data)) {
      const updated = result.data;
      replaceDomain(updated);
      setMessage(domainResultMessage(key, updated));
      if (updated.status !== 'VERIFIED') {
        setOpenDns((current) => ({ ...current, [updated.id]: false }));
      }
    }
    router.refresh();
  }

  async function copy(domainId: string, value: string, field: 'host' | 'value') {
    try {
      await navigator.clipboard.writeText(value);
      setCopied({ id: domainId, field });
      setError('');
    } catch {
      setError(field === 'host' ? 'Could not copy the host.' : 'Could not copy the value.');
    }
  }

  function toggleRequests(domain: OrganizationDomainView, enabled: boolean) {
    if (pending !== null || domain.status !== 'VERIFIED') return;
    if (!enabled && domain.joinEnabled) {
      setDialog({ kind: 'disable', id: domain.id });
      return;
    }
    void run(`join-${domain.id}`, `/organizations/domains/${domain.id}`, 'PATCH', {
      joinEnabled: enabled,
    });
  }

  return (
    <section className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
      <h2 className="bg-white/[0.03] px-4 py-3 text-[13px] font-medium text-white">
        Domain management
      </h2>
      <div className="space-y-4 px-4 py-4">
        <p className="max-w-2xl text-sm leading-6 text-[#a1a1aa]">
          Verification proves you control a company domain. People with a
          matching verified email can request access, and an administrator
          still approves every person.
        </p>
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            void addDomain();
          }}
        >
          <Input
            aria-label="Company domain"
            value={domainInput}
            placeholder="company.com"
            onChange={(event) => setDomainInput(event.target.value)}
            className="border-white/10 bg-transparent"
          />
          <Button
            type="submit"
            disabled={pending !== null}
            className="h-9 shrink-0 rounded-lg border border-white/10 bg-[#3a3a3a] px-5 text-white hover:bg-[#444444]"
          >
            {busyLabel(pending, 'add', 'Add domain', 'Adding…')}
          </Button>
        </form>
        {domains.length === 0 ? (
          <p className="text-sm text-[#a1a1aa]">No company domains yet.</p>
        ) : (
          <ul className="space-y-3">
            {domains.map((domain) => {
              const verified = domain.status === 'VERIFIED';
              const dnsOpen = !verified || openDns[domain.id] === true;
              return (
                <li
                  key={domain.id}
                  aria-labelledby={`domain-name-${domain.id}`}
                  className="space-y-4 rounded-xl border border-white/10 px-3 py-3 sm:px-4"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0 space-y-2">
                      <h3
                        id={`domain-name-${domain.id}`}
                        className="truncate text-sm font-medium text-white"
                      >
                        {domain.domain}
                      </h3>
                      <div className="flex flex-wrap gap-2">
                        <span
                          className={
                            verified
                              ? 'rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-xs text-emerald-200'
                              : 'rounded-full border border-amber-300/30 bg-amber-300/10 px-2 py-0.5 text-xs text-amber-100'
                          }
                        >
                          {verified ? 'Verified' : 'Pending verification'}
                        </span>
                        <span className="rounded-full border border-white/10 px-2 py-0.5 text-xs text-[#d4d4d8]">
                          {domain.joinEnabled ? 'Requests enabled' : 'Requests off'}
                        </span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-3 sm:justify-end">
                      <div className="sm:text-right">
                        <label
                          htmlFor={`allow-requests-${domain.id}`}
                          className="text-sm text-white"
                        >
                          Allow requests
                        </label>
                        <p className="text-xs leading-5 text-[#a1a1aa]">
                          {verified
                            ? 'Employees can ask to join. You approve each person.'
                            : 'Available after this domain is verified.'}
                        </p>
                      </div>
                      <Switch
                        id={`allow-requests-${domain.id}`}
                        checked={domain.joinEnabled}
                        disabled={pending !== null || !verified}
                        aria-label={`Allow requests for ${domain.domain}`}
                        onCheckedChange={(checked) => toggleRequests(domain, checked)}
                      />
                    </div>
                  </div>

                  {verified ? (
                    <p className="text-sm leading-6 text-[#a1a1aa]">
                      This domain is verified. Requests stay available until you
                      turn them off, remove the domain, or a DNS recheck fails.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <p className="text-sm leading-6 text-[#a1a1aa]">
                        Verify this domain first. At your DNS provider, add a
                        TXT record with the host and value below, then choose
                        Verify. DNS can take a few minutes to appear.
                      </p>
                      {cardError?.id === domain.id ? (
                        <p role="alert" className="text-sm text-destructive">
                          {cardError.text}
                        </p>
                      ) : null}
                    </div>
                  )}

                  {verified ? (
                    <Button
                      type="button"
                      variant="ghost"
                      aria-expanded={dnsOpen}
                      aria-controls={`dns-${domain.id}`}
                      onClick={() =>
                        setOpenDns((current) => ({
                          ...current,
                          [domain.id]: !dnsOpen,
                        }))
                      }
                      className="h-8 px-2 text-[#d4d4d8]"
                    >
                      {dnsOpen ? 'Hide DNS record' : 'DNS record'}
                    </Button>
                  ) : null}

                  {dnsOpen ? (
                    <div id={`dns-${domain.id}`}>
                      <DnsRecordTable
                        domain={domain}
                        copied={copied?.id === domain.id ? copied.field : null}
                        onCopy={(field) =>
                          void copy(
                            domain.id,
                            field === 'host' ? domain.challengeHost : domain.challengeRecord,
                            field,
                          )
                        }
                      />
                    </div>
                  ) : null}

                  <div className="flex flex-wrap gap-2">
                    {verified ? null : (
                      <Button
                        type="button"
                        disabled={pending !== null}
                        onClick={() =>
                          void run(
                            `verify-${domain.id}`,
                            `/organizations/domains/${domain.id}/verify`,
                            'POST',
                          )
                        }
                        className="h-9 rounded-lg border border-white/10 bg-[#3a3a3a] px-4 text-white hover:bg-[#444444]"
                      >
                        {busyLabel(pending, `verify-${domain.id}`, 'Verify', 'Checking…')}
                      </Button>
                    )}
                    {verified ? (
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={pending !== null}
                        onClick={() =>
                          void run(
                            `recheck-${domain.id}`,
                            `/organizations/domains/${domain.id}/recheck`,
                            'POST',
                          )
                        }
                        className="h-8 text-[#d4d4d8]"
                      >
                        {busyLabel(pending, `recheck-${domain.id}`, 'Recheck', 'Rechecking…')}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={pending !== null}
                      onClick={() => setDialog({ kind: 'regenerate', id: domain.id })}
                      className="h-8 text-[#a1a1aa]"
                    >
                      {busyLabel(
                        pending,
                        `regenerate-${domain.id}`,
                        'New record',
                        'Replacing…',
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={pending !== null}
                      onClick={() => setDialog({ kind: 'remove', id: domain.id })}
                      className="h-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
                    >
                      {busyLabel(pending, `remove-${domain.id}`, 'Remove', 'Removing…')}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {message ? (
          <p role="status" className="text-sm text-[#d4d4d8]">
            {message}
          </p>
        ) : null}
        <Link href="/dashboard/team" className="text-sm text-[#d4d4d8] underline">
          Review access requests
        </Link>
      </div>

      <AlertDialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {dialog?.kind === 'remove'
                ? `Remove ${dialogDomain?.domain ?? 'this domain'}?`
                : dialog?.kind === 'regenerate'
                  ? `Replace the record for ${dialogDomain?.domain ?? 'this domain'}?`
                  : `Turn off requests for ${dialogDomain?.domain ?? 'this domain'}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {dialog?.kind === 'remove'
                ? 'Pending requests for this domain are cancelled. People who already joined stay members.'
                : dialog?.kind === 'regenerate'
                  ? 'The current TXT record stops working. Requests turn off, and pending requests for this domain are cancelled. Publish the new value and verify it again. People who already joined stay members.'
                  : 'People will not be able to submit new requests. Requests that are already waiting stay in the queue until you approve or reject them.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending !== null}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending !== null || dialog === null}
              className={
                dialog?.kind === 'disable'
                  ? undefined
                  : 'bg-destructive text-destructive-foreground hover:bg-destructive/90'
              }
              onClick={() => {
                if (!dialog) return;
                const current = dialog;
                setDialog(null);
                if (current.kind === 'remove') {
                  void run(
                    `remove-${current.id}`,
                    `/organizations/domains/${current.id}`,
                    'DELETE',
                  );
                } else if (current.kind === 'regenerate') {
                  void run(
                    `regenerate-${current.id}`,
                    `/organizations/domains/${current.id}/regenerate`,
                    'POST',
                  );
                } else {
                  void run(
                    `join-${current.id}`,
                    `/organizations/domains/${current.id}`,
                    'PATCH',
                    { joinEnabled: false },
                  );
                }
              }}
            >
              {dialog?.kind === 'remove'
                ? 'Remove domain'
                : dialog?.kind === 'regenerate'
                  ? 'Replace record'
                  : 'Turn off requests'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function DnsRecordTable({
  domain,
  copied,
  onCopy,
}: {
  domain: OrganizationDomainView;
  copied: 'host' | 'value' | null;
  onCopy: (field: 'host' | 'value') => void;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-white/10">
      <Table className="text-xs">
        <TableHeader>
          <TableRow className="border-white/10 bg-white/[0.03] hover:bg-white/[0.03]">
            <TableHead className="h-8 w-16 px-3 text-[#a1a1aa]">Field</TableHead>
            <TableHead className="h-8 px-3 text-[#a1a1aa]">What to enter</TableHead>
            <TableHead className="h-8 w-20 px-3 text-right text-[#a1a1aa]">
              <span className="sr-only">Copy</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow className="border-white/10 hover:bg-transparent">
            <TableCell className="px-3 py-2 font-medium text-white">Type</TableCell>
            <TableCell className="px-3 py-2 font-medium text-white">TXT</TableCell>
            <TableCell className="px-3 py-2" />
          </TableRow>
          <TableRow className="border-white/10 hover:bg-transparent">
            <TableCell className="px-3 py-2 align-top font-medium text-white">Host</TableCell>
            <TableCell className="px-3 py-2 align-top font-mono text-[#d4d4d8]">
              {domain.challengeHost}
            </TableCell>
            <TableCell className="px-3 py-2 text-right align-top">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-[#d4d4d8]"
                aria-label={`Copy host for ${domain.domain}`}
                onClick={() => onCopy('host')}
              >
                {copied === 'host' ? 'Copied' : 'Copy'}
              </Button>
            </TableCell>
          </TableRow>
          <TableRow className="border-white/10 hover:bg-transparent">
            <TableCell className="px-3 py-2 align-top font-medium text-white">Value</TableCell>
            <TableCell className="px-3 py-2 align-top font-mono text-[#d4d4d8]">
              {domain.challengeRecord}
            </TableCell>
            <TableCell className="px-3 py-2 text-right align-top">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-[#d4d4d8]"
                aria-label={`Copy value for ${domain.domain}`}
                onClick={() => onCopy('value')}
              >
                {copied === 'value' ? 'Copied' : 'Copy'}
              </Button>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );
}
