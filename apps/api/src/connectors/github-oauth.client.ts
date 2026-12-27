import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ConnectorProvider } from '@contexual/database';
import type { ConnectorOAuthTokens } from './connector.adapter';

/** GitHub App user-to-server OAuth does not use classic scopes; permissions are set on the App. */
export const GITHUB_LIVE_PROVIDERS: ConnectorProvider[] = [
  ConnectorProvider.GITHUB,
];

export function isGithubProvider(
  provider: ConnectorProvider,
): provider is typeof ConnectorProvider.GITHUB {
  return provider === ConnectorProvider.GITHUB;
}

type TokenResponse = {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  token_type?: string;
  scope?: string;
};

@Injectable()
export class GithubOAuthClient {
  private readonly logger = new Logger(GithubOAuthClient.name);

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('GITHUB_APP_CLIENT_ID')?.trim() &&
        this.config.get<string>('GITHUB_APP_CLIENT_SECRET')?.trim(),
    );
  }

  requireClientId() {
    const id = this.config.get<string>('GITHUB_APP_CLIENT_ID')?.trim();
    if (!id) throw new Error('GITHUB_APP_CLIENT_ID is not configured');
    return id;
  }

  requireClientSecret() {
    const secret = this.config.get<string>('GITHUB_APP_CLIENT_SECRET')?.trim();
    if (!secret) throw new Error('GITHUB_APP_CLIENT_SECRET is not configured');
    return secret;
  }

  getRedirectUri() {
    const configured = this.config
      .get<string>('GITHUB_OAUTH_REDIRECT_URI')
      ?.trim();
    if (configured) return configured;
    const port = this.config.get<string>('PORT') || '3001';
    return `http://localhost:${port}/api/connectors/github/callback`;
  }

  getAuthUrl(input: { state: string; redirectUri: string }) {
    const params = new URLSearchParams({
      client_id: this.requireClientId(),
      redirect_uri: input.redirectUri,
      state: input.state,
      // GitHub Apps ignore classic scopes for repo access; OAuth Apps need repo/workflow.
      // delete_repo is requested so reconnect can enable repository deletion when granted.
      scope: 'read:user user:email repo workflow delete_repo',
    });
    return {
      url: `https://github.com/login/oauth/authorize?${params.toString()}`,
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
    const profile = await this.fetchUser(body.access_token);
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token ?? null,
      expiresAt: body.expires_in
        ? new Date(Date.now() + body.expires_in * 1000)
        : null,
      externalAccountId: profile.id != null ? String(profile.id) : null,
      externalAccountEmail: profile.email ?? profile.login ?? null,
    };
  }

  async refreshAccessToken(refreshToken: string): Promise<ConnectorOAuthTokens> {
    const body = await this.tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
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
      const clientId = this.requireClientId();
      const clientSecret = this.requireClientSecret();
      const basic = Buffer.from(`${clientId}:${clientSecret}`).toString(
        'base64',
      );
      await fetch(
        `https://api.github.com/applications/${clientId}/token`,
        {
          method: 'DELETE',
          headers: {
            Authorization: `Basic ${basic}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'contexual-connectors',
          },
          body: JSON.stringify({ access_token: token }),
        },
      );
    } catch (error) {
      this.logger.warn(
        `GitHub token revoke failed: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  private async tokenRequest(
    params: Record<string, string>,
  ): Promise<TokenResponse> {
    const response = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'contexual-connectors',
      },
      body: JSON.stringify({
        client_id: this.requireClientId(),
        client_secret: this.requireClientSecret(),
        ...params,
      }),
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`GitHub token exchange failed (${response.status}): ${text.slice(0, 200)}`);
    }
    const body = (await response.json()) as TokenResponse & { error?: string };
    if (!body.access_token) {
      throw new Error(
        body.error
          ? `GitHub OAuth error: ${body.error}`
          : 'GitHub OAuth response missing access_token',
      );
    }
    return body;
  }

  private async fetchUser(accessToken: string): Promise<{
    id?: number;
    login?: string;
    email?: string | null;
  }> {
    const response = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'contexual-connectors',
      },
    });
    if (!response.ok) {
      this.logger.warn(`GitHub /user failed: ${response.status}`);
      return {};
    }
    const user = (await response.json()) as {
      id?: number;
      login?: string;
      email?: string | null;
    };
    if (user.email) return user;

    try {
      const emailsRes = await fetch('https://api.github.com/user/emails', {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'contexual-connectors',
        },
      });
      if (emailsRes.ok) {
        const emails = (await emailsRes.json()) as Array<{
          email: string;
          primary?: boolean;
          verified?: boolean;
        }>;
        const primary =
          emails.find((e) => e.primary && e.verified) ??
          emails.find((e) => e.verified) ??
          emails[0];
        return { ...user, email: primary?.email ?? null };
      }
    } catch {
      // ignore
    }
    return user;
  }
}
