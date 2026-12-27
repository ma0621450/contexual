'use client';

import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api/client';
import { Button } from '@/components/ui/button';

type ActionRequest = {
  id: string;
  toolName: string;
  title: string;
  summary: string;
  consequences: string;
  risk: string;
  status: string;
  provider: string | null;
  expiresAt: string;
  decidedAt: string | null;
  executedAt: string | null;
  resultSummary: string | null;
  errorMessage: string | null;
  createdAt: string;
};

type Preference = {
  lowRiskMode: 'AUTO' | 'ASK';
};

export function ApprovalsClient() {
  const [pending, setPending] = useState<ActionRequest[]>([]);
  const [recent, setRecent] = useState<ActionRequest[]>([]);
  const [preference, setPreference] = useState<Preference>({
    lowRiskMode: 'ASK',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError('');
    const [pendingRes, recentRes, prefRes] = await Promise.all([
      apiFetch<{ requests: ActionRequest[] }>('/connector-actions/pending'),
      apiFetch<{ requests: ActionRequest[] }>('/connector-actions/recent'),
      apiFetch<Preference>('/connector-actions/preferences'),
    ]);
    if (pendingRes.ok) setPending(pendingRes.data.requests);
    if (recentRes.ok) setRecent(recentRes.data.requests);
    if (prefRes.ok) setPreference(prefRes.data);
    if (!pendingRes.ok) setError(pendingRes.error);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(id: string, action: 'approve' | 'reject') {
    setBusy(`${action}:${id}`);
    setError('');
    try {
      const result = await apiFetch(`/connector-actions/${id}/${action}`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      await load();
    } catch {
      setError('Unable to update approval.');
    } finally {
      setBusy(null);
    }
  }

  async function setLowRiskMode(lowRiskMode: 'AUTO' | 'ASK') {
    setBusy('pref');
    try {
      const result = await apiFetch<Preference>('/connector-actions/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ lowRiskMode }),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setPreference(result.data);
    } catch {
      setError('Unable to update preference.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto w-full max-w-[1118px] px-4 pt-8 pb-10 sm:px-6">
      <h1 className="text-[32px] leading-10 font-semibold tracking-[-1.2px] text-white sm:text-[48px] sm:leading-[56px] sm:tracking-[-1.92px]">
        Approvals
      </h1>
      <p className="mt-1 max-w-xl text-sm text-[#a1a1aa]">
        Review connector actions that need your confirmation. High-risk and
        destructive operations always require approval.
      </p>

      {error ? (
        <p role="alert" className="mt-6 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <section className="mt-10 rounded-2xl border border-white/10 bg-[#161616] p-5">
        <h2 className="text-[18px] font-semibold text-white">Preferences</h2>
        <p className="mt-1 text-sm text-[#a1a1aa]">
          Low-risk edits (drafts, comments, file updates) can run automatically
          or ask first. High-risk actions always ask.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button
            type="button"
            className={
              preference.lowRiskMode === 'ASK'
                ? 'h-9 rounded-lg bg-white px-3 text-sm text-[#111111]'
                : 'h-9 rounded-lg bg-[#2a2a2a] px-3 text-sm text-white'
            }
            disabled={busy !== null}
            onClick={() => void setLowRiskMode('ASK')}
          >
            Ask for low-risk
          </Button>
          <Button
            type="button"
            className={
              preference.lowRiskMode === 'AUTO'
                ? 'h-9 rounded-lg bg-white px-3 text-sm text-[#111111]'
                : 'h-9 rounded-lg bg-[#2a2a2a] px-3 text-sm text-white'
            }
            disabled={busy !== null}
            onClick={() => void setLowRiskMode('AUTO')}
          >
            Auto-allow low-risk
          </Button>
        </div>
      </section>

      <section className="mt-10">
        <h2 className="text-[18px] font-semibold text-white">Pending</h2>
        {pending.length === 0 ? (
          <p className="mt-3 text-sm text-[#a1a1aa]">No pending approvals.</p>
        ) : (
          <ul className="mt-4 space-y-3">
            {pending.map((request) => (
              <li
                key={request.id}
                className="rounded-2xl border border-white/10 bg-[#161616] p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-white">
                      {request.title}
                    </p>
                    <p className="mt-1 text-sm text-[#d4d4d8]">
                      {request.summary}
                    </p>
                    <p className="mt-2 text-xs text-[#a1a1aa]">
                      {request.consequences}
                    </p>
                    <p className="mt-2 text-[11px] uppercase tracking-wide text-[#8b8b93]">
                      {request.risk} · expires{' '}
                      {new Date(request.expiresAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      className="h-9 rounded-lg bg-white px-3 text-sm text-[#111111]"
                      disabled={busy !== null}
                      onClick={() => void decide(request.id, 'approve')}
                    >
                      {busy === `approve:${request.id}`
                        ? 'Approving…'
                        : 'Approve'}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-9 text-destructive hover:bg-destructive/10"
                      disabled={busy !== null}
                      onClick={() => void decide(request.id, 'reject')}
                    >
                      Reject
                    </Button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-10">
        <h2 className="text-[18px] font-semibold text-white">Recent</h2>
        {recent.length === 0 ? (
          <p className="mt-3 text-sm text-[#a1a1aa]">No recent activity.</p>
        ) : (
          <ul className="mt-4 space-y-2">
            {recent.slice(0, 20).map((request) => (
              <li
                key={request.id}
                className="rounded-xl border border-white/10 bg-[#161616] px-4 py-3 text-sm text-[#d4d4d8]"
              >
                <span className="font-medium text-white">{request.title}</span>
                <span className="text-[#8b8b93]"> · {request.status}</span>
                <p className="mt-1 text-xs text-[#a1a1aa]">{request.summary}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
