'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api/client';
import { Button } from '@/components/ui/button';
import { AuthButton, AuthHeading, AuthTextButton } from '@/components/auth/AuthControls';
import { requiresFreshMfaLogin, settledAppPath } from '@/lib/auth/mfa';

type Match = {
  organizationId: string;
  organizationName: string;
  pendingRequest: { id: string; createdAt: string } | null;
  lastResolvedStatus: 'APPROVED' | 'REJECTED' | 'CANCELLED' | null;
  joinAvailable?: boolean;
  membership?: { suspended: boolean } | null;
};

type Eligibility = {
  emailDomain: string;
  matches: Match[];
};

export type DomainAccessPhase =
  | 'loading'
  | 'hidden'
  | 'available'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'suspended';

const POLL_MS = 8_000;

type Props = {
  context?: 'onboarding' | 'settings';
  onPhase?: (phase: DomainAccessPhase) => void;
  onCreate?: () => void;
  onJoin?: () => void;
};

function canRequest(match: Match) {
  return match.joinAvailable !== false && !match.membership && !match.pendingRequest;
}

function phaseFor(match: Match | null): DomainAccessPhase {
  if (!match) return 'hidden';
  const activeMember = Boolean(match.membership && !match.membership.suspended);
  if (match.pendingRequest && !activeMember) return 'pending';
  if (match.membership?.suspended) return 'suspended';
  if (activeMember) return 'approved';
  if (match.lastResolvedStatus === 'REJECTED') return 'rejected';
  if (canRequest(match)) return 'available';
  return 'hidden';
}

function chooseMatch(matches: Match[]): Match | null {
  const ranked = ['pending', 'approved', 'rejected', 'suspended', 'available'] as const;
  for (const phase of ranked) {
    const found = matches.find((match) => phaseFor(match) === phase);
    if (found) return found;
  }
  return null;
}

export function DomainAccessCard({
  context = 'settings',
  onPhase,
  onCreate,
  onJoin,
}: Props) {
  const router = useRouter();
  const [matches, setMatches] = useState<Match[] | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const busy = useRef(false);

  const load = useCallback(async () => {
    const result = await apiFetch<Eligibility>('/onboarding/domain-eligibility');
    if (!result.ok) {
      setError(result.error || 'Could not check company access.');
      setMatches([]);
      setLoaded(true);
      return;
    }
    setError('');
    setMatches(Array.isArray(result.data.matches) ? result.data.matches : []);
    setLoaded(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void apiFetch<Eligibility>('/onboarding/domain-eligibility').then((result) => {
      if (cancelled) return;
      if (!result.ok) {
        setError(result.error || 'Could not check company access.');
        setMatches([]);
      } else {
        setError('');
        setMatches(Array.isArray(result.data.matches) ? result.data.matches : []);
      }
      setLoaded(true);
    });
    function refresh() {
      if (document.visibilityState === 'hidden') return;
      void load();
    }
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);

  const selected = matches ? chooseMatch(matches) : null;
  const phase: DomainAccessPhase = !loaded ? 'loading' : phaseFor(selected);

  useEffect(() => {
    onPhase?.(phase);
  }, [onPhase, phase]);

  useEffect(() => {
    if (phase !== 'pending') return;
    const timer = window.setInterval(() => {
      void load();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [load, phase]);

  async function requestAccess(match: Match) {
    if (busy.current || match.pendingRequest || !canRequest(match)) return;
    busy.current = true;
    setPending(match.organizationId);
    setError('');
    const result = await apiFetch<{ id: string; organizationName: string }>(
      '/onboarding/domain-join-requests',
      { method: 'POST', body: JSON.stringify({ organizationId: match.organizationId }) },
    );
    busy.current = false;
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setMatches((current) =>
      (current ?? []).map((item) =>
        item.organizationId === match.organizationId
          ? {
              ...item,
              pendingRequest: { id: result.data.id, createdAt: new Date().toISOString() },
              lastResolvedStatus: null,
            }
          : item,
      ),
    );
  }

  async function cancel(requestId: string) {
    if (busy.current) return;
    busy.current = true;
    setPending(requestId);
    setError('');
    const result = await apiFetch<{ ok: true }>(
      `/onboarding/domain-join-requests/${requestId}/cancel`,
      { method: 'POST' },
    );
    busy.current = false;
    setPending(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setMatches((current) =>
      (current ?? []).map((item) =>
        item.pendingRequest?.id === requestId
          ? { ...item, pendingRequest: null, lastResolvedStatus: 'CANCELLED' }
          : item,
      ),
    );
  }

  async function enterWorkspace(match: Match) {
    if (busy.current) return;
    busy.current = true;
    setPending('enter');
    setError('');
    const result = await apiFetch<{ redirectTo?: string }>(
      '/onboarding/switch-organization',
      { method: 'POST', body: JSON.stringify({ organizationId: match.organizationId }) },
    );
    if (!result.ok) {
      busy.current = false;
      setPending(null);
      if (requiresFreshMfaLogin(result)) {
        router.push('/login?mfa=required&from=%2Fdashboard%2Fchat');
        return;
      }
      setError(result.error);
      return;
    }
    router.push(settledAppPath(result.data.redirectTo ?? '/dashboard'));
    router.refresh();
  }

  if (!loaded) {
    return context === 'onboarding' ? (
      <p role="status" className="text-center text-[16px] text-sub">
        Checking company access…
      </p>
    ) : null;
  }

  if (!selected || phase === 'hidden') {
    return error ? (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    ) : null;
  }

  if (context === 'settings') {
    if (phase === 'approved' || phase === 'suspended') return null;
    return (
      <section className="mt-3 overflow-hidden rounded-2xl border border-white/10 bg-white/[0.02]">
        <h2 className="bg-white/[0.03] px-4 py-3 text-[13px] font-medium text-white">
          Company workspace
        </h2>
        <div className="space-y-3 px-4 py-4">
          <StatusBody
            match={selected}
            phase={phase}
            pending={pending}
            onRequest={() => void requestAccess(selected)}
            onCancel={() =>
              selected.pendingRequest ? void cancel(selected.pendingRequest.id) : undefined
            }
            onEnter={() => void enterWorkspace(selected)}
          />
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </section>
    );
  }

  if (phase === 'available') {
    return (
      <ChoiceButton
        title={`Request access to ${selected.organizationName}`}
        description="An administrator still has to approve you."
        disabled={pending !== null}
        onClick={() => void requestAccess(selected)}
      />
    );
  }

  return (
    <div className="flex w-full flex-col gap-[37px]">
      <AuthHeading
        align="center"
        title={
          phase === 'approved'
            ? 'Access approved'
            : phase === 'rejected'
              ? 'Request declined'
              : phase === 'suspended'
                ? 'Access is suspended'
                : 'Waiting for approval'
        }
        subtitle={
          phase === 'approved'
            ? `${selected.organizationName} approved your request. Open that workspace when you are ready.`
            : phase === 'rejected'
              ? `An administrator at ${selected.organizationName} declined this request. You are not a member of that workspace.`
              : phase === 'suspended'
                ? `Your access to ${selected.organizationName} is suspended. An administrator has to restore it before you can open the workspace.`
                : `${selected.organizationName} has your request. An administrator must approve it before you can enter.`
        }
      />
      <StatusBody
        match={selected}
        phase={phase}
        pending={pending}
        onRequest={() => void requestAccess(selected)}
        onCancel={() =>
          selected.pendingRequest ? void cancel(selected.pendingRequest.id) : undefined
        }
        onEnter={() => void enterWorkspace(selected)}
        prominent
      />
      {error ? (
        <p role="alert" className="text-center text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {onCreate || onJoin ? (
        <p className="text-center text-[14px] text-sub">
          {onCreate ? (
            <AuthTextButton onClick={onCreate} disabled={pending !== null}>
              Create a workspace
            </AuthTextButton>
          ) : null}
          {onCreate && onJoin ? <span> or </span> : null}
          {onJoin ? (
            <AuthTextButton onClick={onJoin} disabled={pending !== null}>
              use an invitation code
            </AuthTextButton>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

function StatusBody({
  match,
  phase,
  pending,
  onRequest,
  onCancel,
  onEnter,
  prominent = false,
}: {
  match: Match;
  phase: DomainAccessPhase;
  pending: string | null;
  onRequest: () => void;
  onCancel: () => void;
  onEnter: () => void;
  prominent?: boolean;
}) {
  if (phase === 'pending' && match.pendingRequest) {
    return (
      <div className="flex flex-col items-center gap-4">
        <ol className="w-full space-y-2 text-left text-sm" aria-label="Request progress">
          <li className="text-[#d4d4d8]">1. Request sent</li>
          <li className="text-white" aria-current="step">
            2. Pending approval
          </li>
          <li className="text-[#5c5c5c]">3. Access approved</li>
        </ol>
        <p className="text-sm text-[#a1a1aa]">
          Pending approval for {match.organizationName}. You can leave this page
          and come back. The request stays on your account.
        </p>
        {prominent ? (
          <AuthButton type="button" onClick={onCancel} disabled={pending !== null}>
            {pending === match.pendingRequest.id ? 'Cancelling…' : 'Cancel request'}
          </AuthButton>
        ) : (
          <Button
            type="button"
            variant="ghost"
            onClick={onCancel}
            disabled={pending !== null}
            className="h-8 text-[#a1a1aa]"
          >
            {pending === match.pendingRequest.id ? 'Cancelling…' : 'Cancel request'}
          </Button>
        )}
      </div>
    );
  }

  if (phase === 'approved') {
    return (
      <div className="flex flex-col items-center gap-4">
        <p className="text-sm text-[#d4d4d8]">
          <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-xs text-emerald-200">
            Approved
          </span>
        </p>
        {prominent ? (
          <AuthButton type="button" onClick={onEnter} disabled={pending !== null}>
            {pending === 'enter' ? 'Opening…' : 'Go to My Workspace'}
          </AuthButton>
        ) : (
          <Button type="button" onClick={onEnter} disabled={pending !== null}>
            {pending === 'enter' ? 'Opening…' : 'Go to My Workspace'}
          </Button>
        )}
      </div>
    );
  }

  if (phase === 'rejected') {
    return (
      <div className="flex flex-col items-center gap-4 text-center">
        <p className="text-sm text-[#a1a1aa]">
          {canRequest(match)
            ? 'You can send a new request. It still needs an administrator’s approval.'
            : 'A new request is not available right now. Create your own workspace or join with an invitation.'}
        </p>
        {canRequest(match) ? (
          prominent ? (
            <AuthButton type="button" onClick={onRequest} disabled={pending !== null}>
              {pending === match.organizationId
                ? 'Requesting…'
                : `Request access to ${match.organizationName}`}
            </AuthButton>
          ) : (
            <Button
              type="button"
              onClick={onRequest}
              disabled={pending !== null}
              className="h-9 rounded-lg border border-white/10 bg-[#3a3a3a] px-4 text-white hover:bg-[#444444]"
            >
              {pending === match.organizationId
                ? 'Requesting…'
                : `Request access to ${match.organizationName}`}
            </Button>
          )
        ) : null}
      </div>
    );
  }

  if (phase === 'available') {
    return (
      <Button
        type="button"
        disabled={pending !== null}
        onClick={onRequest}
        className="h-9 rounded-lg border border-white/10 bg-[#3a3a3a] px-4 text-white hover:bg-[#444444]"
      >
        {pending === match.organizationId
          ? 'Requesting…'
          : `Request access to ${match.organizationName}`}
      </Button>
    );
  }

  return null;
}

function ChoiceButton({
  title,
  description,
  disabled,
  onClick,
}: {
  title: string;
  description: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
      className="group flex w-full items-center justify-between gap-4 rounded-[6px] border border-line px-[25px] py-[20px] text-left transition-colors hover:border-line-strong hover:bg-raised focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/25 disabled:opacity-60"
    >
      <span className="flex flex-col gap-[6px]">
        <span className="text-[18px] leading-[normal] text-white">{title}</span>
        <span className="text-[14px] leading-[1.4] text-sub">{description}</span>
      </span>
    </button>
  );
}
