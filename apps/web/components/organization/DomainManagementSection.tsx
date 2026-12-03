'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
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

export function DomainManagementSection({ domains: initialDomains }: Props) {
  const router = useRouter();
  const [domains, setDomains] = useState(initialDomains);
  const [domainInput, setDomainInput] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [removeId, setRemoveId] = useState<string | null>(null);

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
    setPending('add');
    setError('');
    setMessage('');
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
    setPending(key);
    setError('');
    setMessage('');
    const result = await apiFetch<OrganizationDomainView | { ok: true }>(path, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (method === 'DELETE') {
      const id = key.replace('remove-', '');
      setDomains((current) => current.filter((domain) => domain.id !== id));
      setMessage('Domain removed. Existing members stay in the workspace.');
    } else if ('domain' in result.data) {
      replaceDomain(result.data);
      setMessage(domainResultMessage(key, result.data));
    }
    router.refresh();
  }

  async function copy(value: string, label: 'Host' | 'Value') {
    try {
      await navigator.clipboard.writeText(value);
      setMessage(`${label} copied.`);
      setError('');
    } catch {
      setError(`Could not copy the ${label.toLowerCase()}.`);
    }
  }

  return (
    <section className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
      <h2 className="bg-white/[0.03] px-4 py-3 text-[13px] font-medium text-white">
        Domain management
      </h2>
      <div className="space-y-4 px-4 py-4">
        <p className="text-xs text-[#5c5c5c]">
          Verify a company email domain with a DNS TXT record. People with a
          matching verified email can request access, and an admin still has to
          approve them. Verified domains stay active until you remove them or a
          DNS recheck fails.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            aria-label="Company domain"
            value={domainInput}
            placeholder="company.com"
            onChange={(event) => setDomainInput(event.target.value)}
            className="border-white/10 bg-transparent"
          />
          <Button
            type="button"
            disabled={pending !== null}
            onClick={() => void addDomain()}
            className="h-9 rounded-lg border border-white/10 bg-[#3a3a3a] px-5 text-white hover:bg-[#444444]"
          >
            {pending === 'add' ? 'Adding…' : 'Add domain'}
          </Button>
        </div>
        {domains.length === 0 ? (
          <p className="text-sm text-[#a1a1aa]">No company domains yet.</p>
        ) : (
          <ul className="space-y-3">
            {domains.map((domain) => (
              <li
                key={domain.id}
                className="space-y-3 rounded-xl border border-white/10 px-3 py-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium text-white">{domain.domain}</p>
                    <p className="text-xs text-[#a1a1aa]">
                      {domain.status === 'VERIFIED' ? 'Verified' : 'Pending verification'}
                      {domain.joinEnabled ? ' · Requests on' : ' · Requests off'}
                    </p>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-[#d4d4d8]">
                    <input
                      type="checkbox"
                      checked={domain.joinEnabled}
                      disabled={pending !== null || domain.status !== 'VERIFIED'}
                      onChange={(event) =>
                        void run(
                          `join-${domain.id}`,
                          `/organizations/domains/${domain.id}`,
                          'PATCH',
                          { joinEnabled: event.target.checked },
                        )
                      }
                    />
                    Allow requests
                  </label>
                </div>
                {domain.status !== 'VERIFIED' ? (
                  <p className="text-xs text-[#a1a1aa]">
                    Verify this domain first. Add the TXT record below at your DNS
                    provider, then click Verify.
                  </p>
                ) : (
                  <p className="text-xs text-[#a1a1aa]">
                    This TXT record is the one currently published for this domain.
                  </p>
                )}
                <div className="overflow-hidden rounded-lg border border-white/10">
                  <Table className="text-xs">
                    <TableHeader>
                      <TableRow className="border-white/10 bg-white/[0.03] hover:bg-white/[0.03]">
                        <TableHead className="h-8 w-16 px-3 text-[#a1a1aa]">Field</TableHead>
                        <TableHead className="h-8 px-3 text-[#a1a1aa]">What to enter</TableHead>
                        <TableHead className="h-8 w-16 px-3 text-right text-[#a1a1aa]">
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
                        <TableCell className="px-3 py-2 align-top font-medium text-white">
                          Host
                        </TableCell>
                        <TableCell className="px-3 py-2 align-top font-mono break-all whitespace-normal text-[#d4d4d8]">
                          {domain.challengeHost}
                        </TableCell>
                        <TableCell className="px-3 py-2 text-right align-top">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 text-[#a1a1aa]"
                            aria-label="Copy host"
                            onClick={() => void copy(domain.challengeHost, 'Host')}
                          >
                            Copy
                          </Button>
                        </TableCell>
                      </TableRow>
                      <TableRow className="border-white/10 hover:bg-transparent">
                        <TableCell className="px-3 py-2 align-top font-medium text-white">
                          Value
                        </TableCell>
                        <TableCell className="px-3 py-2 align-top font-mono break-all whitespace-normal text-[#d4d4d8]">
                          {domain.challengeRecord}
                        </TableCell>
                        <TableCell className="px-3 py-2 text-right align-top">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 text-[#a1a1aa]"
                            aria-label="Copy value"
                            onClick={() => void copy(domain.challengeRecord, 'Value')}
                          >
                            Copy
                          </Button>
                        </TableCell>
                      </TableRow>
                    </TableBody>
                  </Table>
                </div>
                <div className="flex flex-wrap gap-2">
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
                    className="h-8 rounded-lg border border-white/10 bg-[#3a3a3a] px-3 text-white hover:bg-[#444444]"
                  >
                    {pending === `verify-${domain.id}` ? 'Checking…' : 'Verify'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={pending !== null || domain.status !== 'VERIFIED'}
                    onClick={() =>
                      void run(
                        `recheck-${domain.id}`,
                        `/organizations/domains/${domain.id}/recheck`,
                        'POST',
                      )
                    }
                    className="h-8 text-[#a1a1aa]"
                  >
                    Recheck
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={pending !== null}
                    onClick={() =>
                      void run(
                        `regenerate-${domain.id}`,
                        `/organizations/domains/${domain.id}/regenerate`,
                        'POST',
                      )
                    }
                    className="h-8 text-[#a1a1aa]"
                  >
                    New record
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={pending !== null}
                    onClick={() => setRemoveId(domain.id)}
                    className="h-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
                  >
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
        {message ? <p className="text-sm text-[#d4d4d8]">{message}</p> : null}
        <Link href="/dashboard/team" className="text-sm text-[#d4d4d8] underline">
          Review access requests
        </Link>
      </div>
      <AlertDialog open={removeId !== null} onOpenChange={(open) => !open && setRemoveId(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this domain?</AlertDialogTitle>
            <AlertDialogDescription>
              Pending requests for this domain are cancelled. People who already
              joined stay members.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending !== null}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending !== null || removeId === null}
              onClick={() => {
                if (!removeId) return;
                void run(`remove-${removeId}`, `/organizations/domains/${removeId}`, 'DELETE');
                setRemoveId(null);
              }}
            >
              Remove domain
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
