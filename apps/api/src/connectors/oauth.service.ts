import { createHmac, timingSafeEqual } from 'crypto';
import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectorProvider,
  ConnectorScope,
} from '@contexual/database';
import {
  GOOGLE_LIVE_PROVIDERS,
  isGoogleLiveProvider,
} from './google-oauth.client';

export type ConnectorOAuthState = {
  organizationId: string;
  userId: string;
  /** @deprecated use plugins — kept for older in-flight states */
  provider?: ConnectorProvider;
  plugins: ConnectorProvider[];
  scope: ConnectorScope;
  exp: number;
};

@Injectable()
export class ConnectorOAuthService {
  constructor(private readonly config: ConfigService) {}

  getRedirectUri() {
    const configured = this.config
      .get<string>('GOOGLE_OAUTH_REDIRECT_URI')
      ?.trim();
    if (configured) return configured;
    const port = this.config.get<string>('PORT') || '3001';
    return `http://localhost:${port}/api/connectors/google/callback`;
  }

  getWebConnectorsUrl() {
    const webUrl = (
      this.config.get<string>('WEB_URL') || 'http://localhost:3000'
    ).replace(/\/$/, '');
    return `${webUrl}/dashboard/connectors`;
  }

  assertGoogleConfigured() {
    if (
      !this.config.get<string>('GOOGLE_CLIENT_ID')?.trim() ||
      !this.config.get<string>('GOOGLE_CLIENT_SECRET')?.trim()
    ) {
      throw new ServiceUnavailableException(
        'Google connectors are not configured on this server',
      );
    }
  }

  signGithubState(
    payload: {
      organizationId: string;
      userId: string;
      scope: ConnectorScope;
    },
    ttlSeconds = 600,
  ) {
    const state: ConnectorOAuthState = {
      organizationId: payload.organizationId,
      userId: payload.userId,
      plugins: [ConnectorProvider.GITHUB],
      provider: ConnectorProvider.GITHUB,
      scope: payload.scope,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    };
    const body = Buffer.from(JSON.stringify(state)).toString('base64url');
    const sig = this.hmac(body);
    return `${body}.${sig}`;
  }

  verifyGithubState(raw: string): ConnectorOAuthState {
    const [body, sig] = raw.split('.');
    if (!body || !sig) {
      throw new BadRequestException('Invalid OAuth state');
    }
    const expected = this.hmac(body);
    const left = Buffer.from(sig);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !timingSafeEqual(left, right)) {
      throw new BadRequestException('Invalid OAuth state signature');
    }
    let parsed: ConnectorOAuthState;
    try {
      parsed = JSON.parse(
        Buffer.from(body, 'base64url').toString('utf8'),
      ) as ConnectorOAuthState;
    } catch {
      throw new BadRequestException('Invalid OAuth state payload');
    }
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      throw new BadRequestException('OAuth state expired');
    }
    if (!parsed.organizationId || !parsed.userId || !parsed.scope) {
      throw new BadRequestException('OAuth state is incomplete');
    }
    const plugins =
      Array.isArray(parsed.plugins) && parsed.plugins.length > 0
        ? parsed.plugins
        : parsed.provider
          ? [parsed.provider]
          : [];
    if (!plugins.includes(ConnectorProvider.GITHUB)) {
      throw new BadRequestException('Unexpected connector provider');
    }
    parsed.plugins = [ConnectorProvider.GITHUB];
    return parsed;
  }

  normalizePlugins(plugins: ConnectorProvider[]): ConnectorProvider[] {
    const unique = [...new Set(plugins)].filter(isGoogleLiveProvider);
    if (unique.length === 0) {
      throw new BadRequestException(
        'Select at least one Google plugin (Drive, Gmail, or Calendar)',
      );
    }
    const allowed = new Set(unique);
    return GOOGLE_LIVE_PROVIDERS.filter((p) => allowed.has(p));
  }

  signState(
    payload: Omit<ConnectorOAuthState, 'exp' | 'provider'> & {
      plugins: ConnectorProvider[];
    },
    ttlSeconds = 600,
  ) {
    const plugins = this.normalizePlugins(payload.plugins);
    const state: ConnectorOAuthState = {
      organizationId: payload.organizationId,
      userId: payload.userId,
      plugins,
      provider: plugins[0],
      scope: payload.scope,
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
    };
    const body = Buffer.from(JSON.stringify(state)).toString('base64url');
    const sig = this.hmac(body);
    return `${body}.${sig}`;
  }

  verifyState(raw: string): ConnectorOAuthState {
    const [body, sig] = raw.split('.');
    if (!body || !sig) {
      throw new BadRequestException('Invalid OAuth state');
    }
    const expected = this.hmac(body);
    const left = Buffer.from(sig);
    const right = Buffer.from(expected);
    if (
      left.length !== right.length ||
      !timingSafeEqual(left, right)
    ) {
      throw new BadRequestException('Invalid OAuth state signature');
    }
    let parsed: ConnectorOAuthState;
    try {
      parsed = JSON.parse(
        Buffer.from(body, 'base64url').toString('utf8'),
      ) as ConnectorOAuthState;
    } catch {
      throw new BadRequestException('Invalid OAuth state payload');
    }
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) {
      throw new BadRequestException('OAuth state expired');
    }
    if (!parsed.organizationId || !parsed.userId || !parsed.scope) {
      throw new BadRequestException('OAuth state is incomplete');
    }
    const plugins =
      Array.isArray(parsed.plugins) && parsed.plugins.length > 0
        ? parsed.plugins
        : parsed.provider
          ? [parsed.provider]
          : [];
    parsed.plugins = this.normalizePlugins(plugins);
    return parsed;
  }

  private hmac(body: string) {
    const secret = this.config.getOrThrow<string>('JWT_SECRET');
    return createHmac('sha256', secret).update(body).digest('base64url');
  }
}
