'use client';

import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api/client';
import { Button } from '@/components/ui/button';

type Match = {
  organizationId: string;
  organizationName: string;
  pendingRequest: { id: string; createdAt: string } | null;
  lastResolvedStatus: 'APPROVED' | 'REJECTED' | 'CANCELLED' | null;
};

type Eligibility = {
  emailDomain: string;
  matches: Match[];
};

export function DomainAccessCard() {
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void apiFetch<Eligibility>('/onboarding/domain-eligibility').then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setMatches([]);
        return;
      }
      setMatches(Array.isArray(result.data.matches) ? result.data.matches : []);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!matches || matches.length === 0) return null;

  async function requestAccess(organizationId: string) {
    setPending(organizationId);
    setError('');
    const result = await apiFetch<{ id: string; organizationName: string }>(
      '/onboarding/domain-join-requests',
      { method: 'POST', body: JSON.stringify({ organizationId }) },
    );
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setMatches((current) =>
      (current ?? []).map((match) =>
        match.organizationId === organizationId
          ? {
              ...match,
              pendingRequest: { id: result.data.id, createdAt: new Date().toISOString() },
              lastResolvedStatus: null,
            }
          : match,
      ),
    );
  }

  async function cancel(requestId: string) {
    setPending(requestId);
    setError('');
    const result = await apiFetch<{ ok: true }>(
      `/onboarding/domain-join-requests/${requestId}/cancel`,
      { method: 'POST' },
    );
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setMatches((current) =>
      (current ?? []).map((match) =>
        match.pendingRequest?.id === requestId
          ? { ...match, pendingRequest: null, lastResolvedStatus: 'CANCELLED' }
          : match,
      ),
    );
  }

  return (
    <section className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
      <h2 className="bg-white/[0.03] px-4 py-3 text-[13px] font-medium text-white">
        Company workspace
      </h2>
      <div className="space-y-3 px-4 py-4">
        {matches.map((match) => (
          <div key={match.organizationId} className="space-y-2">
            {match.pendingRequest ? (
              <>
                <p className="text-sm text-white">
                  Your request to join {match.organizationName} was sent. An admin
                  has to approve it before you become a member.
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  disabled={pending !== null}
                  onClick={() => void cancel(match.pendingRequest!.id)}
                  className="h-8 text-[#a1a1aa]"
                >
                  {pending === match.pendingRequest.id ? 'Cancelling…' : 'Cancel request'}
                </Button>
              </>
            ) : (
              <>
                {match.lastResolvedStatus === 'REJECTED' ? (
                  <p className="text-xs text-[#a1a1aa]">
                    Your previous request was declined. You can request again.
                  </p>
                ) : null}
                <Button
                  type="button"
                  disabled={pending !== null}
                  onClick={() => void requestAccess(match.organizationId)}
                  className="h-9 rounded-lg border border-white/10 bg-[#3a3a3a] px-4 text-white hover:bg-[#444444]"
                >
                  {pending === match.organizationId
                    ? 'Requesting…'
                    : `Request access to ${match.organizationName}`}
                </Button>
              </>
            )}
          </div>
        ))}
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </section>
  );
}
