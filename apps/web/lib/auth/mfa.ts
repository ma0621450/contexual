export type MfaLoginResponse = {
  requiresMfa?: boolean;
  totpConfirmed?: boolean;
  redirectTo?: string;
  assurance?: 'PASSWORD' | 'MFA_VERIFIED';
  user?: { id: string; email: string; name: string };
};

export type MfaEnrollment = {
  secret: string;
  otpauthUrl: string;
};

export type MfaConfirmation = MfaLoginResponse & {
  recoveryCodes?: string[];
};

export type MfaFailureKind = 'expired' | 'invalid' | 'rate-limit' | 'failure';

/** Sign-in step that must keep the pending cookie and must not refresh a session. */
export function isMfaLoginStep(pathname: string, mfaParam: string | null): boolean {
  return pathname === '/login' && mfaParam === 'required';
}

const MFA_CHALLENGE_PATHS = new Set([
  '/auth/mfa/enroll',
  '/auth/mfa/confirm',
  '/auth/mfa/verify',
  '/auth/mfa/recovery/verify',
  '/auth/mfa/cancel',
]);

/** Pending-credential routes. Signed-in account management is not included. */
export function isMfaApiPath(path: string): boolean {
  return MFA_CHALLENGE_PATHS.has(path);
}

export function mfaLoginPath(
  totpConfirmed?: boolean,
  returnPath?: string | null,
): string {
  const params = new URLSearchParams({ mfa: 'required' });
  if (totpConfirmed === true) params.set('setup', '0');
  if (totpConfirmed === false) params.set('setup', '1');
  if (returnPath) params.set('from', returnPath);
  return `/login?${params.toString()}`;
}

/**
 * `/dashboard` exists only to redirect to chat. Opening it starts a second
 * navigation that cancels wherever the person goes next.
 */
export function settledAppPath(path: string): string {
  return path === '/dashboard' ? '/dashboard/chat' : path;
}

function sendsToOnboarding(path: string) {
  return path === '/onboarding' || path.startsWith('/onboarding?');
}

/**
 * A saved dashboard address must not override the server. After removal the
 * login link is still `?from=/dashboard`, while the account no longer has a
 * workspace.
 */
export function postAuthDestination(
  redirectTo: string | undefined,
  returnPath: string | null | undefined,
  fallback = '/dashboard',
): string {
  const server = redirectTo ?? fallback;
  const returnIsWorkspace = Boolean(returnPath?.startsWith('/dashboard'));
  if (sendsToOnboarding(server) && (!returnPath || returnIsWorkspace)) {
    return '/onboarding';
  }
  return settledAppPath(returnPath ?? server);
}

/** Where to go after a session response, without treating a pending step as signed in. */
export function sessionDestination(
  data: MfaLoginResponse,
  fallback = '/dashboard',
  returnPath?: string | null,
): string {
  if (data.requiresMfa) return mfaLoginPath(data.totpConfirmed, returnPath);
  return postAuthDestination(data.redirectTo, returnPath, fallback);
}

export function loginPathPreservingReturn(returnPath: string | null): string {
  if (!returnPath) return '/login';
  return `/login?from=${encodeURIComponent(returnPath)}`;
}

/**
 * A full session was refused because the workspace now requires MFA.
 * The API does not mint a pending credential on that refusal, so the person
 * has to sign in again.
 */
export function requiresFreshMfaLogin(result: {
  status?: number;
  error: string;
}): boolean {
  return (
    result.status === 401 && /mfa verification is required/i.test(result.error)
  );
}

export function classifyMfaError(
  status: number | undefined,
  error: string,
  code?: string,
): MfaFailureKind {
  if (status === 429 || code === 'RATE_LIMITED') return 'rate-limit';
  if (/invalid (authentication|recovery) code/i.test(error)) return 'invalid';
  if (status === 401) return 'expired';
  return 'failure';
}

export function recoveryCodesDocument(codes: string[]): string {
  return [
    'Promplex recovery codes',
    'Each code works once. Promplex will not show these codes again.',
    '',
    ...codes,
    '',
  ].join('\n');
}

export function formatTotpSecret(secret: string): string {
  const compact = secret.replace(/\s+/g, '');
  return compact.match(/.{1,4}/g)?.join(' ') ?? compact;
}
