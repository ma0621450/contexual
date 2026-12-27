import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ConnectorProvider } from '@contexual/database';
import type { ConnectorOAuthTokens } from './connector.adapter';

export const GOOGLE_PLUGIN_SCOPES: Record<
  'GOOGLE_DRIVE' | 'GOOGLE_GMAIL' | 'GOOGLE_CALENDAR',
  string[]
> = {
  GOOGLE_DRIVE: [
    'https://www.googleapis.com/auth/drive',
    'openid',
    'email',
    'profile',
  ],
  GOOGLE_GMAIL: [
    'https://www.googleapis.com/auth/gmail.modify',
    'openid',
    'email',
    'profile',
  ],
  GOOGLE_CALENDAR: [
    'https://www.googleapis.com/auth/calendar',
    'openid',
    'email',
    'profile',
  ],
};

export type GoogleLiveProvider =
  | typeof ConnectorProvider.GOOGLE_DRIVE
  | typeof ConnectorProvider.GOOGLE_GMAIL
  | typeof ConnectorProvider.GOOGLE_CALENDAR;

export const GOOGLE_LIVE_PROVIDERS: GoogleLiveProvider[] = [
  ConnectorProvider.GOOGLE_DRIVE,
  ConnectorProvider.GOOGLE_GMAIL,
  ConnectorProvider.GOOGLE_CALENDAR,
];

export function isGoogleLiveProvider(
  provider: ConnectorProvider,
): provider is GoogleLiveProvider {
  return (GOOGLE_LIVE_PROVIDERS as ConnectorProvider[]).includes(provider);
}

export function scopesForPlugins(plugins: ConnectorProvider[]): string {
  const scopes = new Set<string>();
  for (const plugin of plugins) {
    if (plugin === ConnectorProvider.GOOGLE_DRIVE) {
      GOOGLE_PLUGIN_SCOPES.GOOGLE_DRIVE.forEach((s) => scopes.add(s));
    } else if (plugin === ConnectorProvider.GOOGLE_GMAIL) {
      GOOGLE_PLUGIN_SCOPES.GOOGLE_GMAIL.forEach((s) => scopes.add(s));
    } else if (plugin === ConnectorProvider.GOOGLE_CALENDAR) {
      GOOGLE_PLUGIN_SCOPES.GOOGLE_CALENDAR.forEach((s) => scopes.add(s));
    }
  }
  return [...scopes].join(' ');
}

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
};

@Injectable()
export class GoogleOAuthClient {
  private readonly logger = new Logger(GoogleOAuthClient.name);

  constructor(private readonly config: ConfigService) {}

  requireClientId() {
    const id = this.config.get<string>('GOOGLE_CLIENT_ID')?.trim();
    if (!id) throw new Error('GOOGLE_CLIENT_ID is not configured');
    return id;
  }

  requireClientSecret() {
    const secret = this.config.get<string>('GOOGLE_CLIENT_SECRET')?.trim();
    if (!secret) throw new Error('GOOGLE_CLIENT_SECRET is not configured');
    return secret;
  }

  getAuthUrl(input: {
    state: string;
    redirectUri: string;
    plugins: ConnectorProvider[];
  }) {
    const scope = scopesForPlugins(input.plugins);
    if (!scope) {
      throw new Error('No Google scopes selected');
    }
    const params = new URLSearchParams({
      client_id: this.requireClientId(),
      redirect_uri: input.redirectUri,
      response_type: 'code',
      scope,
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state: input.state,
    });
    return {
      url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
    };
  }

  async exchangeCode(input: {
    code: string;
    redirectUri: string;
  }): Promise<ConnectorOAuthTokens> {
    const body = await this.tokenRequest({
      code: input.code,
      redirect_uri: input.redirectUri,
      grant_type: 'authorization_code',
    });
    const profile = await this.fetchDriveAbout(body.access_token);
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? null,
      expiresAt: body.expires_in
        ? new Date(Date.now() + body.expires_in * 1000)
        : null,
      externalAccountId: profile?.id ?? null,
      externalAccountEmail: profile?.emailAddress ?? null,
    };
  }

  async refreshAccessToken(refreshToken: string): Promise<ConnectorOAuthTokens> {
    const body = await this.tokenRequest({
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? refreshToken,
      expiresAt: body.expires_in
        ? new Date(Date.now() + body.expires_in * 1000)
        : null,
    };
  }

  async revokeToken(token: string): Promise<void> {
    try {
      await fetch('https://oauth2.googleapis.com/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      this.logger.warn(
        `Google token revoke failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async googleFetch(
    accessToken: string,
    url: string,
    init?: RequestInit,
  ): Promise<Response> {
    const headers = new Headers(init?.headers);
    headers.set('Authorization', `Bearer ${accessToken}`);
    if (init?.body && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    return fetch(url, {
      ...init,
      headers,
      signal: init?.signal ?? AbortSignal.timeout(30_000),
    });
  }

  private async tokenRequest(
    params: Record<string, string>,
  ): Promise<TokenResponse> {
    const body = new URLSearchParams({
      client_id: this.requireClientId(),
      client_secret: this.requireClientSecret(),
      ...params,
    });
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `Google token exchange failed (${response.status}): ${text.slice(0, 200)}`,
      );
    }
    return (await response.json()) as TokenResponse;
  }

  private async fetchDriveAbout(
    accessToken: string,
  ): Promise<{ id?: string; emailAddress?: string } | null> {
    // Prefer OAuth userinfo so Calendar/Gmail-only connects still get an email
    // even without Drive scope.
    try {
      const userinfo = await this.googleFetch(
        accessToken,
        'https://www.googleapis.com/oauth2/v3/userinfo',
      );
      if (userinfo.ok) {
        const json = (await userinfo.json()) as {
          sub?: string;
          email?: string;
        };
        if (json.sub || json.email) {
          return { id: json.sub, emailAddress: json.email };
        }
      }
    } catch {
      // fall through
    }
    try {
      const response = await this.googleFetch(
        accessToken,
        'https://www.googleapis.com/drive/v3/about?fields=user(id,emailAddress)',
      );
      if (!response.ok) return null;
      const json = (await response.json()) as {
        user?: { id?: string; emailAddress?: string };
      };
      return json.user ?? null;
    } catch {
      return null;
    }
  }
}
