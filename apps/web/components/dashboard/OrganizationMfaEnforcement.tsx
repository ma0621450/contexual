'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api/client';
import { mfaLoginPath, type MfaLoginResponse } from '@/lib/auth/mfa';
import {
  isOrganizationMfaStatus,
  organizationMfaReturnPath,
  type OrganizationMfaAction,
  type OrganizationMfaStatus,
} from '@/lib/auth/organization-mfa';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

type Props = {
  isAdmin: boolean;
  initialAction?: OrganizationMfaAction | null;
};

export function OrganizationMfaEnforcement({
  isAdmin,
  initialAction = null,
}: Props) {
  const router = useRouter();
  const [status, setStatus] = useState<OrganizationMfaStatus | null>(null);
  const [loadError, setLoadError] = useState('');
  const [denied, setDenied] = useState('');
  const [chosen, setChosen] = useState<OrganizationMfaAction | null>(null);
  const [declinedInitial, setDeclinedInitial] = useState(false);
  const [formError, setFormError] = useState('');
  const [needsEnrollment, setNeedsEnrollment] = useState(false);
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const suggested =
    !declinedInitial &&
    status &&
    initialAction &&
    ((initialAction === 'enable' && !status.enforceMfa) ||
      (initialAction === 'disable' && status.enforceMfa))
      ? initialAction
      : null;
  const dialog = chosen ?? suggested;

  function applyStatus(
    result: Awaited<ReturnType<typeof apiFetch<OrganizationMfaStatus>>>,
  ) {
    if (!result.ok) {
      if (
        result.code === 'insufficient_role' ||
        result.code === 'impersonation_forbidden'
      ) {
        setDenied(result.error);
        setStatus(null);
        return;
      }
      setLoadError(result.error);
      return;
    }
    if (!isOrganizationMfaStatus(result.data)) {
      setLoadError('Workspace MFA status could not be read.');
      return;
    }
    setStatus(result.data);
    setLoadError('');
    setDenied('');
  }

  async function load() {
    applyStatus(await apiFetch<OrganizationMfaStatus>('/organizations/mfa-enforcement'));
  }

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    void apiFetch<OrganizationMfaStatus>('/organizations/mfa-enforcement').then(
      (result) => {
        if (cancelled) return;
        applyStatus(result);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  async function submit(action: OrganizationMfaAction) {
    if (submitting) return;
    setSubmitting(true);
    setFormError('');
    setNeedsEnrollment(false);
    const result = await apiFetch<{ enforceMfa: boolean; changed: boolean }>(
      `/organizations/mfa-enforcement/${action}`,
      { method: 'POST' },
    );
    if (!result.ok) {
      if (result.code === 'mfa_assurance_required') {
        await beginStepUp(action);
        return;
      }
      setFormError(result.error);
      setSubmitting(false);
      return;
    }
    setChosen(null);
    setDeclinedInitial(true);
    setMessage(
      result.data.changed
        ? action === 'enable'
          ? 'MFA enforcement is now enabled for this workspace.'
          : 'MFA enforcement is now disabled for this workspace.'
        : 'MFA enforcement was already in that state.',
    );
    await load();
    setSubmitting(false);
  }

  async function beginStepUp(action: OrganizationMfaAction) {
    const stepped = await apiFetch<MfaLoginResponse>('/auth/mfa/step-up', {
      method: 'POST',
    });
    setSubmitting(false);
    if (!stepped.ok) {
      setFormError(stepped.error);
      return;
    }
    if (stepped.data.requiresMfa) {
      router.push(
        mfaLoginPath(stepped.data.totpConfirmed, organizationMfaReturnPath(action)),
      );
      return;
    }
    if (stepped.data.assurance === 'PASSWORD') {
      setNeedsEnrollment(true);
      setFormError(
        'Set up two-step verification before changing MFA enforcement. Verification has not started, and this workspace stays unchanged until you confirm the policy again.',
      );
      return;
    }
    setFormError(
      'Confirm your authenticator before changing MFA enforcement. Verification has not started.',
    );
  }

  async function startEnrollment(action: OrganizationMfaAction) {
    if (submitting) return;
    setSubmitting(true);
    setFormError('');
    const stepped = await apiFetch<MfaLoginResponse>('/auth/mfa/step-up', {
      method: 'POST',
      body: JSON.stringify({ enroll: true }),
    });
    setSubmitting(false);
    if (!stepped.ok || !stepped.data.requiresMfa) {
      setFormError(
        stepped.ok
          ? 'Two-step verification could not be started. This workspace is unchanged.'
          : stepped.error,
      );
      return;
    }
    router.push(
      mfaLoginPath(false, organizationMfaReturnPath(action)),
    );
  }

  if (!isAdmin || denied) {
    return (
      <div className="space-y-2 border-t border-white/10 pt-4">
        <p className="text-[13px] text-white">Workspace MFA enforcement</p>
        <p className="text-xs text-[#5c5c5c]">
          {denied ||
            'Only an active administrator can manage MFA enforcement for this workspace.'}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3 border-t border-white/10 pt-4">
      <p className="text-[13px] text-white">Workspace MFA enforcement</p>
      <p className="text-xs text-[#5c5c5c]">
        This status is for the active workspace. Signing in can still require
        an authenticator because of your account or another workspace.
      </p>
      {loadError ? <p className="text-sm text-destructive">{loadError}</p> : null}
      {!status && !loadError ? (
        <p className="text-xs text-[#5c5c5c]">Loading workspace MFA enforcement…</p>
      ) : null}
      {status ? (
        <>
          <p className="text-[13px] text-white">
            {status.enforceMfa
              ? 'MFA enforcement is enabled.'
              : 'MFA enforcement is disabled.'}
          </p>
          <ul className="space-y-1 text-xs text-[#d4d4d8]">
            <li>Active members: {status.activeMemberCount}</li>
            <li>Confirmed authenticators: {status.confirmedMemberCount}</li>
            <li>Without a confirmed authenticator: {status.unenrolledMemberCount}</li>
            <li>
              {status.canEnable
                ? 'This workspace meets the requirement to enable enforcement.'
                : status.reason ||
                  'This workspace cannot enable enforcement.'}
            </li>
          </ul>
          {status.enforceMfa ? (
            <Button
              type="button"
              disabled={submitting}
              onClick={() => {
                setFormError('');
                setChosen('disable');
              }}
              className="h-9 rounded-lg border border-white/10 bg-transparent px-4 text-white hover:bg-white/5"
            >
              Disable enforcement
            </Button>
          ) : (
            <Button
              type="button"
              disabled={submitting || !status.canEnable}
              onClick={() => {
                setFormError('');
                setChosen('enable');
              }}
              className="h-9 rounded-lg bg-[#2a2a2a] px-4 text-white hover:bg-[#333333]"
            >
              Enable enforcement
            </Button>
          )}
        </>
      ) : null}
      {message ? <p className="text-sm text-[#d4d4d8]">{message}</p> : null}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open && !submitting) {
            setChosen(null);
            setDeclinedInitial(true);
            setFormError('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {dialog === 'enable'
                ? 'Enable MFA enforcement?'
                : 'Disable MFA enforcement?'}
            </DialogTitle>
            <DialogDescription>
              {dialog === 'enable'
                ? 'Members without a confirmed authenticator will need to complete MFA before they can use protected workspace resources.'
                : 'This workspace will no longer require MFA. People may still need an authenticator because of another workspace or their own account.'}
            </DialogDescription>
          </DialogHeader>
          {formError ? (
            <p className="text-sm text-destructive">{formError}</p>
          ) : null}
          {needsEnrollment ? (
            <div className="space-y-2">
              <p className="text-xs text-[#d4d4d8]">
                Use the personal two-step verification setup. After you save
                the recovery codes, you return here and confirm this change
                yourself.
              </p>
              <Button
                type="button"
                disabled={submitting || dialog === null}
                onClick={() => {
                  if (dialog) void startEnrollment(dialog);
                }}
                className="h-9 rounded-lg bg-[#2a2a2a] px-4 text-white hover:bg-[#333333]"
              >
                Set up authenticator
              </Button>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              disabled={submitting}
              onClick={() => {
                setChosen(null);
                setDeclinedInitial(true);
                setFormError('');
              }}
              className="h-9 rounded-lg border border-white/10 bg-transparent px-4 text-white hover:bg-white/5"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={submitting || dialog === null}
              onClick={() => {
                if (dialog) void submit(dialog);
              }}
              className="h-9 rounded-lg bg-[#2a2a2a] px-4 text-white hover:bg-[#333333]"
            >
              {submitting
                ? 'Saving…'
                : dialog === 'enable'
                  ? 'Confirm and enable'
                  : 'Confirm and disable'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
