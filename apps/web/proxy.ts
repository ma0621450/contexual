import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  ACCESS_TOKEN_COOKIE,
  REFRESH_TOKEN_COOKIE,
} from '@/lib/auth/constants';
import { gateRedirect } from '@/lib/auth/gate';
import { verifyAccessToken } from '@/lib/auth/jwt';
import { isMfaLoginStep } from '@/lib/auth/mfa';

const INTERNAL_API_URL =
  process.env.INTERNAL_API_URL ?? 'http://localhost:3001';
const API_TIMEOUT_MS = Number(process.env.API_PROXY_TIMEOUT_MS ?? 3000);

type RefreshResult = 'refreshed' | 'rejected' | 'unavailable' | 'not-attempted';

function copySetCookieHeaders(source: Response, target: NextResponse) {
  const headers = source.headers as Headers & {
    getSetCookie?: () => string[];
  };
  const setCookies = headers.getSetCookie?.() ?? [];

  if (setCookies.length > 0) {
    for (const cookie of setCookies) {
      target.headers.append('set-cookie', cookie);
    }
    return;
  }

  const setCookie = source.headers.get('set-cookie');
  if (setCookie) {
    target.headers.append('set-cookie', setCookie);
  }
}

async function refreshAndRetry(
  request: NextRequest,
): Promise<{ result: RefreshResult; response?: NextResponse }> {
  const refreshToken = request.cookies.get(REFRESH_TOKEN_COOKIE)?.value;
  if (!refreshToken) {
    return { result: 'not-attempted' };
  }

  try {
    const response = await fetch(`${INTERNAL_API_URL}/api/auth/refresh`, {
      method: 'POST',
      headers: { cookie: request.headers.get('cookie') ?? '' },
      cache: 'no-store',
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });

    if (response.status === 401 || response.status === 403) {
      return { result: 'rejected' };
    }
    if (!response.ok) {
      return { result: 'unavailable' };
    }

    const retryResponse = NextResponse.redirect(request.nextUrl);
    copySetCookieHeaders(response, retryResponse);
    return { result: 'refreshed', response: retryResponse };
  } catch {
    return { result: 'unavailable' };
  }
}

function redirectToLogin(request: NextRequest, clearCookies: boolean) {
  const loginUrl = new URL('/login', request.url);
  loginUrl.searchParams.set(
    'from',
    `${request.nextUrl.pathname}${request.nextUrl.search}`,
  );
  const response = NextResponse.redirect(loginUrl);
  if (clearCookies) {
    response.cookies.delete(ACCESS_TOKEN_COOKIE);
    response.cookies.delete(REFRESH_TOKEN_COOKIE);
  }
  return response;
}

export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (
    pathname.startsWith('/api') ||
    pathname.startsWith('/_next') ||
    pathname.includes('.')
  ) {
    return NextResponse.next();
  }

  const accessToken = request.cookies.get(ACCESS_TOKEN_COOKIE)?.value;
  const payload = accessToken ? await verifyAccessToken(accessToken) : null;
  const isAuthenticated = payload !== null;
  const mfaStep = isMfaLoginStep(pathname, request.nextUrl.searchParams.get('mfa'));
  let refreshResult: RefreshResult = 'not-attempted';

  if (!isAuthenticated && !mfaStep && request.cookies.has(REFRESH_TOKEN_COOKIE)) {
    const refresh = await refreshAndRetry(request);
    refreshResult = refresh.result;
    if (refresh.response) {
      return refresh.response;
    }
  }

  const destination = gateRedirect({
    pathname,
    search,
    searchParams: request.nextUrl.searchParams,
    payload,
  });
  if (!destination) return NextResponse.next();
  if (destination.startsWith('/login') && refreshResult === 'rejected') {
    return redirectToLogin(request, true);
  }
  return NextResponse.redirect(new URL(destination, request.url));
}

export const config = {
  // `/_next/*` includes the development HMR socket. Matching it in the proxy
  // turns the upgrade into a normal response, so the client runtime never
  // finishes and page effects do not run.
  matcher: ['/((?!_next/|favicon.ico).*)'],
};
