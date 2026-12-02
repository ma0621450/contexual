'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { apiFetch } from '@/lib/api/client';
import {
  classifyMfaError,
  formatTotpSecret,
  loginPathPreservingReturn,
  recoveryCodesDocument,
  settledAppPath,
  type MfaConfirmation,
  type MfaEnrollment,
  type MfaLoginResponse,
} from '@/lib/auth/mfa';
import { AuthCenteredLayout } from '@/components/auth/AuthShell';
import {
  AuthButton,
  AuthFooter,
  AuthHeading,
  AuthInput,
  AuthNotice,
  AuthTextButton,
  AuthTextLink,
} from '@/components/auth/AuthControls';
import { OtpInput } from '@/components/auth/OtpInput';
import { QrCode } from '@/components/auth/QrCode';

const EMPTY_CODE = ['', '', '', '', '', ''];

type Setup = 'enroll' | 'verify' | 'unknown';
type Screen = 'loading' | 'enroll' | 'verify' | 'recovery' | 'codes' | 'expired';

export function MfaChallenge({
  setup,
  returnPath,
}: {
  setup: Setup;
  returnPath: string | null;
}) {
  const router = useRouter();
  const [screen, setScreen] = useState<Screen>(setup === 'verify' ? 'verify' : 'loading');
  const [enrollment, setEnrollment] = useState<MfaEnrollment | null>(null);
  const [digits, setDigits] = useState(EMPTY_CODE);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [codes, setCodes] = useState<string[]>([]);
  const [destination, setDestination] = useState('/dashboard');
  const [acknowledged, setAcknowledged] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState('');

  useEffect(() => {
    if (setup === 'verify') return;
    let cancelled = false;

    void apiFetch<MfaEnrollment>('/auth/mfa/enroll', { method: 'POST' }).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setEnrollment(result.data);
        setScreen('enroll');
        return;
      }
      if (/already enrolled/i.test(result.error)) {
        setScreen('verify');
        return;
      }
      setError(result.error);
      setScreen(classifyMfaError(result.status, result.error, result.code) === 'expired'
        ? 'expired'
        : 'enroll');
    });

    return () => {
      cancelled = true;
    };
  }, [setup]);

  function showFailure(status: number | undefined, message: string, code?: string) {
    const kind = classifyMfaError(status, message, code);
    if (kind === 'expired') {
      setScreen('expired');
      setError('');
      return;
    }
    setError(
      kind === 'rate-limit'
        ? message
        : kind === 'invalid'
          ? message
          : message || 'Something went wrong. Please try again.',
    );
  }

  async function submitCode(event: React.FormEvent) {
    event.preventDefault();
    if (loading) return;
    const code = digits.join('');
    if (!/^\d{6}$/.test(code)) {
      setError('Enter the 6-digit code');
      return;
    }
    setError('');
    setLoading(true);
    const path = screen === 'enroll' ? '/auth/mfa/confirm' : '/auth/mfa/verify';
    const result = await apiFetch<MfaConfirmation>(path, {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
    setLoading(false);
    if (!result.ok) {
      showFailure(result.status, result.error, result.code);
      setDigits(EMPTY_CODE);
      return;
    }
    if (screen === 'enroll' && result.data.recoveryCodes?.length) {
      setCodes(result.data.recoveryCodes);
      setDestination(
        settledAppPath(returnPath ?? result.data.redirectTo ?? '/dashboard'),
      );
      setScreen('codes');
      return;
    }
    finish(result.data);
  }

  async function submitRecovery(event: React.FormEvent) {
    event.preventDefault();
    if (loading) return;
    const code = recoveryCode.trim();
    if (code.length < 8) {
      setError('Enter a recovery code');
      return;
    }
    setError('');
    setLoading(true);
    const result = await apiFetch<MfaLoginResponse>('/auth/mfa/recovery/verify', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
    setLoading(false);
    if (!result.ok) {
      showFailure(result.status, result.error, result.code);
      return;
    }
    finish(result.data);
  }

  function finish(data: MfaLoginResponse) {
    router.push(settledAppPath(returnPath ?? data.redirectTo ?? '/dashboard'));
  }

  async function cancelEnrollment() {
    if (loading) return;
    setLoading(true);
    setError('');
    const result = await apiFetch<{ cancelled: boolean; requiresMfa: boolean }>(
      '/auth/mfa/cancel',
      { method: 'POST' },
    );
    setLoading(false);
    if (!result.ok) {
      showFailure(result.status, result.error, result.code);
      return;
    }
    if (!result.data.cancelled) {
      setError('Two-step verification is still required for this account.');
      return;
    }
    const destination = returnPath?.startsWith('/dashboard/settings')
      ? '/dashboard/settings'
      : settledAppPath(returnPath ?? '/dashboard');
    router.push(destination);
  }

  async function copyText(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
    } catch {
      setCopied('');
      setError('Copy is not available in this browser. Download the codes instead.');
    }
  }

  function downloadCodes() {
    const blob = new Blob([recoveryCodesDocument(codes)], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'promplex-recovery-codes.txt';
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function printCodes() {
    window.print();
  }

  const backHref = loginPathPreservingReturn(returnPath);

  return (
    <AuthCenteredLayout>
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          .mfa-recovery-sheet, .mfa-recovery-sheet * { visibility: visible !important; }
          .mfa-recovery-sheet { position: absolute; inset: 0; background: white; color: black; }
        }
      `}</style>
      {screen === 'loading' ? (
        <div className="flex flex-col items-center gap-8">
          <AuthHeading align="center" title="Checking your authenticator" subtitle="One moment." />
          {setup !== 'verify' ? (
            <>
              <AuthNotice tone="error">{error}</AuthNotice>
              <AuthTextButton disabled={loading} onClick={() => cancelEnrollment()}>
                Cancel
              </AuthTextButton>
            </>
          ) : null}
        </div>
      ) : null}

      {screen === 'expired' ? (
        <div className="flex flex-col items-center gap-8 text-center">
          <AuthHeading
            align="center"
            title="Sign in again"
            subtitle="This verification step expired. Your password or Google sign-in needs to be repeated."
          />
          {returnPath?.startsWith('/dashboard/settings') ? (
            <AuthTextLink href="/dashboard/settings">Back to settings</AuthTextLink>
          ) : (
            <AuthTextLink href={backHref}>Return to sign in</AuthTextLink>
          )}
        </div>
      ) : null}

      {screen === 'enroll' ? (
        <form onSubmit={submitCode} className="flex flex-col gap-8" noValidate>
          <AuthHeading
            align="center"
            title="Set up your authenticator"
            subtitle="Use an authenticator app such as Google Authenticator, 1Password, or Authy. Scan the code, then enter the six-digit code it shows."
          />
          {enrollment?.secret && enrollment.otpauthUrl ? (
            <>
              <QrCode value={enrollment.otpauthUrl} />
              <div className="flex flex-col gap-2 text-center">
                <p className="text-[14px] text-sub">
                  Or enter this secret manually. It stays on this screen only.
                </p>
                <p className="break-all font-mono text-[15px] tracking-[0.12em] text-white">
                  {formatTotpSecret(enrollment.secret)}
                </p>
                <AuthTextButton
                  className="text-[14px]"
                  onClick={() => void copyText(enrollment.secret, 'secret')}
                >
                  {copied === 'secret' ? 'Secret copied' : 'Copy secret'}
                </AuthTextButton>
              </div>
            </>
          ) : (
            <AuthNotice tone="error">{error}</AuthNotice>
          )}
          <div className="flex flex-col items-center gap-4">
            <OtpInput
              length={6}
              value={digits}
              onChange={setDigits}
              invalid={Boolean(error)}
              disabled={loading || !enrollment}
            />
            <AuthNotice tone="error">{enrollment ? error : ''}</AuthNotice>
          </div>
          <AuthButton disabled={loading || !enrollment}>
            {loading ? 'Confirming…' : 'Confirm authenticator'}
          </AuthButton>
          <AuthFooter align="center">
            <AuthTextButton disabled={loading} onClick={() => cancelEnrollment()}>
              Cancel
            </AuthTextButton>
          </AuthFooter>
        </form>
      ) : null}

      {screen === 'verify' ? (
        <form onSubmit={submitCode} className="flex flex-col items-center gap-8" noValidate>
          <AuthHeading
            align="center"
            title="Enter your code"
            subtitle="Open your authenticator app and enter the six-digit code for Promplex."
          />
          <OtpInput
            length={6}
            value={digits}
            onChange={setDigits}
            invalid={Boolean(error)}
            disabled={loading}
          />
          <AuthNotice tone="error">{error}</AuthNotice>
          <AuthButton disabled={loading} className="max-w-none">
            {loading ? 'Verifying…' : 'Verify'}
          </AuthButton>
          <div className="text-center text-[16px] leading-[normal] text-sub">
            <AuthTextButton onClick={() => { setError(''); setScreen('recovery'); }}>
              Use a recovery code
            </AuthTextButton>
            {' · '}
            <AuthTextLink href={backHref}>Return to sign in</AuthTextLink>
          </div>
        </form>
      ) : null}

      {screen === 'recovery' ? (
        <form onSubmit={submitRecovery} className="flex flex-col gap-8" noValidate>
          <AuthHeading
            align="center"
            title="Use a recovery code"
            subtitle="Each code works once. Enter one of the codes you saved when the authenticator was confirmed."
          />
          <AuthInput
            label="Recovery code"
            name="recoveryCode"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={recoveryCode}
            onChange={(event) => setRecoveryCode(event.target.value)}
            error={error}
          />
          <AuthButton disabled={loading}>
            {loading ? 'Verifying…' : 'Verify recovery code'}
          </AuthButton>
          <div className="text-center text-[16px] leading-[normal] text-sub">
            <AuthTextButton onClick={() => { setError(''); setScreen('verify'); }}>
              Use an authenticator code
            </AuthTextButton>
            {' · '}
            <AuthTextLink href={backHref}>Return to sign in</AuthTextLink>
          </div>
        </form>
      ) : null}

      {screen === 'codes' ? (
        <div className="flex flex-col gap-8">
          <div className="mfa-recovery-sheet flex flex-col gap-6">
            <AuthHeading
              align="center"
              title="Save your recovery codes"
              subtitle="These codes are shown once. Each one signs you in if you lose the authenticator. Store them somewhere only you can open."
            />
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {codes.map((code) => (
                <li
                  key={code}
                  className="rounded-[6px] border border-line px-3 py-2 text-center font-mono text-[15px] tracking-wide text-white"
                >
                  {code}
                </li>
              ))}
            </ul>
          </div>
          <div className="flex flex-wrap justify-center gap-x-4 gap-y-2 print:hidden">
            <AuthTextButton onClick={() => void copyText(codes.join('\n'), 'codes')}>
              {copied === 'codes' ? 'Codes copied' : 'Copy codes'}
            </AuthTextButton>
            <AuthTextButton onClick={downloadCodes}>Download</AuthTextButton>
            <AuthTextButton onClick={printCodes}>Print</AuthTextButton>
          </div>
          <label className="flex items-start gap-3 text-left text-[14px] leading-[1.45] text-soft print:hidden">
            <input
              type="checkbox"
              className="mt-1"
              checked={acknowledged}
              onChange={(event) => setAcknowledged(event.target.checked)}
            />
            I have saved these codes. I understand Promplex will not show them again.
          </label>
          <AuthButton
            type="button"
            className="print:hidden"
            disabled={!acknowledged}
            onClick={() => finish({ redirectTo: destination })}
          >
            Continue
          </AuthButton>
        </div>
      ) : null}
    </AuthCenteredLayout>
  );
}
