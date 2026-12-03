import { isMfaLoginStep, postAuthDestination, settledAppPath } from '@/lib/auth/mfa';
import { getInviteReturnPath, getSafeInternalReturnPath } from '@/lib/auth/return-path';

const PUBLIC_ROUTES = ['/login', '/signup', '/forgot-password', '/reset-password'];
const AUTH_FLOW_ROUTES = ['/verify-email', '/onboarding'];
const PROTECTED_ROUTES = ['/dashboard'];

export type GateSession = {
  emailVerified: boolean;
  hasMembership: boolean;
};

function matchesRoute(pathname: string, routes: string[]) {
  return routes.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`),
  );
}

function loginPath(pathname: string, search: string) {
  return `/login?from=${encodeURIComponent(`${pathname}${search}`)}`;
}

/**
 * Where the proxy should send this request, or null to continue.
 * Membership in the access token is only a hint. A removed member's token can
 * still say they have a workspace after the API has rejected it.
 */
export function gateRedirect(input: {
  pathname: string;
  search: string;
  searchParams: { get(name: string): string | null; has(name: string): boolean };
  payload: GateSession | null;
}): string | null {
  const { pathname, search, searchParams, payload } = input;
  const authenticated = payload !== null;
  const mfaStep = isMfaLoginStep(pathname, searchParams.get('mfa'));
  const inviteToken = pathname === '/onboarding' ? searchParams.get('invite') : null;
  const inviteReturnPath = inviteToken ? getInviteReturnPath(inviteToken) : null;

  if (authenticated && !mfaStep && matchesRoute(pathname, PUBLIC_ROUTES)) {
    if (pathname === '/login' && searchParams.get('reauth') === '1') return null;
    if (!payload.emailVerified) return '/verify-email';
    if (!payload.hasMembership) return '/onboarding';
    return settledAppPath('/dashboard');
  }

  if (!authenticated && matchesRoute(pathname, PROTECTED_ROUTES)) {
    return loginPath(pathname, search);
  }

  if (!authenticated && matchesRoute(pathname, AUTH_FLOW_ROUTES) && !inviteReturnPath) {
    return loginPath(pathname, search);
  }

  if (!authenticated || !payload) return null;

  if (
    !payload.emailVerified &&
    pathname !== '/verify-email' &&
    (matchesRoute(pathname, PROTECTED_ROUTES) ||
      matchesRoute(pathname, AUTH_FLOW_ROUTES))
  ) {
    if (!inviteReturnPath) return '/verify-email';
    return `/verify-email?from=${encodeURIComponent(inviteReturnPath)}`;
  }

  if (
    payload.emailVerified &&
    !payload.hasMembership &&
    matchesRoute(pathname, PROTECTED_ROUTES)
  ) {
    return '/onboarding?reason=membership';
  }

  if (
    payload.emailVerified &&
    payload.hasMembership &&
    pathname === '/onboarding' &&
    !searchParams.has('invite') &&
    searchParams.get('action') !== 'create' &&
    searchParams.get('reason') !== 'membership'
  ) {
    return settledAppPath('/dashboard');
  }

  if (payload.emailVerified && pathname === '/verify-email') {
    const requested = getSafeInternalReturnPath(searchParams.get('from'));
    const fallback = payload.hasMembership ? '/dashboard' : '/onboarding';
    return postAuthDestination(fallback, requested, fallback);
  }

  return null;
}
