import { NextResponse } from 'next/server';
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE } from '@/lib/auth/constants';

const INTERNAL_API_URL = process.env.INTERNAL_API_URL ?? 'http://localhost:3001';
const API_TIMEOUT_MS = Number(process.env.API_SERVER_TIMEOUT_MS ?? 3000);

type Profile = {
  activeOrganizationId: string | null;
  memberships: { organizationId: string; suspended: boolean }[];
};

function setCookieLines(response: Response) {
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const lines = headers.getSetCookie?.() ?? [];
  if (lines.length > 0) return lines;
  const single = response.headers.get('set-cookie');
  return single ? [single] : [];
}

function mergeCookies(current: string, lines: string[]) {
  const jar = new Map<string, string>();
  for (const part of current.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq > 0) jar.set(trimmed.slice(0, eq), trimmed.slice(eq + 1));
  }
  for (const line of lines) {
    const pair = line.split(';')[0] ?? '';
    const eq = pair.indexOf('=');
    if (eq > 0) jar.set(pair.slice(0, eq), pair.slice(eq + 1));
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join('; ');
}

function expire(name: string) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

function redirectTo(request: Request, path: string, cookies: string[], clear = false) {
  const response = NextResponse.redirect(new URL(path, request.url));
  for (const cookie of cookies) response.headers.append('set-cookie', cookie);
  if (clear) {
    response.headers.append('set-cookie', expire(ACCESS_TOKEN_COOKIE));
    response.headers.append('set-cookie', expire(REFRESH_TOKEN_COOKIE));
  }
  return response;
}

async function callApi(path: string, cookie: string, init?: RequestInit) {
  return fetch(`${INTERNAL_API_URL}/api${path}`, {
    ...init,
    headers: {
      cookie,
      ...(init?.body ? { 'content-type': 'application/json' } : {}),
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
}

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  let cookie = request.headers.get('cookie') ?? '';
  const carried: string[] = [];

  async function call(path: string, init?: RequestInit) {
    const response = await callApi(path, cookie, init);
    const lines = setCookieLines(response);
    if (lines.length > 0) {
      carried.push(...lines);
      cookie = mergeCookies(cookie, lines);
    }
    return response;
  }

  try {
    let me = await call('/auth/me');
    if (me.status === 401 || me.status === 403) {
      const refresh = await call('/auth/refresh', { method: 'POST' });
      if (!refresh.ok) {
        return redirectTo(request, '/login?reauth=1', carried, true);
      }
      me = await call('/auth/me');
    }
    if (!me.ok) {
      return redirectTo(request, '/login?reauth=1', carried, true);
    }

    const profile = (await me.json()) as Profile;
    const memberships = Array.isArray(profile.memberships) ? profile.memberships : [];
    const unsuspended = memberships.filter((membership) => !membership.suspended);
    const active = unsuspended.find(
      (membership) => membership.organizationId === profile.activeOrganizationId,
    );

    if (!active && unsuspended[0]) {
      const switched = await call('/onboarding/switch-organization', {
        method: 'POST',
        body: JSON.stringify({ organizationId: unsuspended[0].organizationId }),
      });
      if (switched.status === 401) {
        const body = (await switched.json().catch(() => null)) as {
          message?: string;
        } | null;
        if (/mfa verification is required/i.test(body?.message ?? '')) {
          return redirectTo(
            request,
            '/login?mfa=required&from=%2Fdashboard%2Fchat',
            carried,
          );
        }
        return redirectTo(request, '/login?reauth=1', carried, true);
      }
      if (!switched.ok) {
        return redirectTo(request, '/onboarding?reason=membership', carried);
      }
    } else if (!active) {
      return redirectTo(request, '/onboarding?reason=membership', carried);
    }

    return redirectTo(request, '/dashboard/chat', carried);
  } catch {
    return new NextResponse(
      'Workspace data is unavailable. Try again in a moment.',
      { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } },
    );
  }
}
