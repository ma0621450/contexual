'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export type DomainJoinRequestView = {
  id: string;
  userId: string;
  name: string;
  email: string;
  matchedDomain: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  createdAt: string;
  resolvedAt: string | null;
  resolutionCode: string | null;
  rejectionNote: string | null;
};

const HISTORY = ['APPROVED', 'REJECTED', 'CANCELLED'] as const;

type Props = {
  requests: DomainJoinRequestView[];
};

export function DomainJoinRequestsSection({ requests: initialRequests }: Props) {
  const router = useRouter();
  const [requests, setRequests] = useState(initialRequests);
  const [history, setHistory] = useState<DomainJoinRequestView[]>([]);
  const [historyStatus, setHistoryStatus] = useState<(typeof HISTORY)[number] | null>(
    null,
  );
  const [error, setError] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [note, setNote] = useState('');

  async function approve(id: string) {
    setPending(`approve-${id}`);
    setError('');
    const result = await apiFetch<{ ok: true }>(
      `/organizations/domain-join-requests/${id}/approve`,
      { method: 'POST' },
    );
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setRequests((current) => current.filter((request) => request.id !== id));
    router.refresh();
  }

  async function reject() {
    if (!rejectId) return;
    setPending(`reject-${rejectId}`);
    setError('');
    const result = await apiFetch<{ ok: true }>(
      `/organizations/domain-join-requests/${rejectId}/reject`,
      { method: 'POST', body: JSON.stringify({ note: note.trim() || undefined }) },
    );
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setRequests((current) => current.filter((request) => request.id !== rejectId));
    setRejectId(null);
    setNote('');
    router.refresh();
  }

  async function loadHistory(status: (typeof HISTORY)[number]) {
    setHistoryStatus(status);
    setPending(`history-${status}`);
    setError('');
    const result = await apiFetch<{ requests: DomainJoinRequestView[] }>(
      `/organizations/domain-join-requests?status=${status}`,
    );
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setHistory(result.data.requests);
  }

  return (
    <section className="mt-4 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.03]">
      <h2 className="px-5 py-4 text-[18px] leading-6 font-semibold text-white sm:px-6">
        Access requests
      </h2>
      {requests.length === 0 ? (
        <p className="border-t border-white/10 px-5 py-4 text-sm text-[#a1a1aa] sm:px-6">
          No pending requests
        </p>
      ) : (
        <ul>
          {requests.map((request) => (
            <li
              key={request.id}
              className="flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-5 py-3 sm:px-6"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium text-white">{request.name}</p>
                <p className="text-sm text-[#a1a1aa]">
                  {request.email} · {request.matchedDomain} ·{' '}
                  <time dateTime={request.createdAt}>
                    {new Date(request.createdAt).toLocaleString()}
                  </time>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={pending !== null}
                  onClick={() => void approve(request.id)}
                  className="h-8 rounded-lg border border-white/10 bg-[#3a3a3a] text-white hover:bg-[#444444]"
                >
                  {pending === `approve-${request.id}` ? 'Approving…' : 'Approve'}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={pending !== null}
                  onClick={() => {
                    setRejectId(request.id);
                    setNote('');
                  }}
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                >
                  Reject
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {error ? <p className="px-5 pb-4 text-sm text-destructive sm:px-6">{error}</p> : null}
      <div className="flex flex-wrap gap-2 border-t border-white/10 px-5 py-3 sm:px-6">
        <span className="text-sm text-[#a1a1aa]">History</span>
        {HISTORY.map((status) => (
          <Button
            key={status}
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending !== null}
            onClick={() => void loadHistory(status)}
            className="text-[#d4d4d8]"
          >
            {pending === `history-${status}` ? 'Loading…' : status.charAt(0) + status.slice(1).toLowerCase()}
          </Button>
        ))}
      </div>
      {historyStatus ? (
        history.length === 0 ? (
          <p className="px-5 pb-4 text-sm text-[#a1a1aa] sm:px-6">
            No {historyStatus.toLowerCase()} requests.
          </p>
        ) : (
          <ul>
            {history.map((request) => (
              <li key={request.id} className="border-t border-white/10 px-5 py-3 sm:px-6">
                <p className="text-sm text-white">
                  {request.name} · {request.email}
                </p>
                <p className="text-xs text-[#a1a1aa]">
                  {request.status}
                  {request.resolutionCode ? ` · ${request.resolutionCode}` : ''}
                  {request.rejectionNote ? ` · ${request.rejectionNote}` : ''}
                </p>
              </li>
            ))}
          </ul>
        )
      ) : null}
      <Dialog open={rejectId !== null} onOpenChange={(open) => !open && setRejectId(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reject this request?</DialogTitle>
            <DialogDescription>
              The person is not added to the workspace. An optional note is included
              in the email.
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label="Rejection note"
            value={note}
            maxLength={500}
            onChange={(event) => setNote(event.target.value)}
            className="border-white/10 bg-transparent"
          />
          <Button
            type="button"
            disabled={pending !== null}
            onClick={() => void reject()}
            className="h-9 rounded-lg border border-white/10 bg-[#3a3a3a] text-white hover:bg-[#444444]"
          >
            {pending?.startsWith('reject-') ? 'Rejecting…' : 'Reject request'}
          </Button>
        </DialogContent>
      </Dialog>
    </section>
  );
}
