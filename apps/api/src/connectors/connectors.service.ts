import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectorConnectionStatus,
  ConnectorProvider,
  ConnectorScope,
  ConnectorSyncJobStatus,
  type Prisma,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { EncryptionService } from '../common/crypto/encryption.service';
import { PrismaService } from '../database/prisma.service';
import { StorageService } from '../files/storage.service';
import {
  assertScopeUserId,
  parseDriveConfig,
  type ConnectorOAuthTokens,
} from './connector.adapter';
import {
  GOOGLE_LIVE_PROVIDERS,
  GoogleOAuthClient,
  isGoogleLiveProvider,
} from './google-oauth.client';
import {
  GithubOAuthClient,
  isGithubProvider,
} from './github-oauth.client';
import { ConnectorOAuthService } from './oauth.service';
import { ConnectorRegistry } from './registry';
import { GithubAdapter } from './adapters/github.adapter';
import {
  fallbackGithubCapabilities,
  isGithubCapabilitiesFresh,
  isNotGithubAppInstallationsError,
  mergeGithubPermissions,
  oauthCapabilitiesFromScopes,
  parseGithubCapabilitiesCache,
  toolsAllowedByPermissions,
  GITHUB_CAPABILITIES_PROBE_VERSION,
  type GithubCapabilities,
} from '../chat/github-capabilities';
import type { GithubToolName } from '../chat/chat-tools';

export type ConnectorConnectionStatusDto = {
  id: string;
  provider: ConnectorProvider;
  scope: ConnectorScope;
  status: ConnectorConnectionStatus;
  externalAccountEmail: string | null;
  folders: Array<{ id: string; name: string }>;
  lastSyncedAt: string | null;
  lastError: string | null;
  connectedAt: string;
  connectedByName: string | null;
  userId: string | null;
  canManage: boolean;
  pendingSync: boolean;
  mode: 'live';
};

@Injectable()
export class ConnectorsService {
  private readonly logger = new Logger(ConnectorsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly oauth: ConnectorOAuthService,
    private readonly registry: ConnectorRegistry,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
    private readonly googleOAuth: GoogleOAuthClient,
    private readonly githubOAuth: GithubOAuthClient,
    private readonly githubAdapter: GithubAdapter,
  ) {}

  async list(organizationId: string, user: AuthUser) {
    await this.purgeOrganizationScopedConnections(organizationId);

    const connections = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.findMany({
        where: {
          organizationId,
          scope: ConnectorScope.USER,
          userId: user.id,
        },
        include: {
          connectedBy: { select: { name: true } },
          syncJobs: {
            where: {
              status: {
                in: [
                  ConnectorSyncJobStatus.PENDING,
                  ConnectorSyncJobStatus.PROCESSING,
                  ConnectorSyncJobStatus.RETRY,
                ],
              },
            },
            take: 1,
            select: { id: true },
          },
        },
        orderBy: { connectedAt: 'desc' },
      }),
    );

    return {
      providers: this.registry.listProviders(),
      googleConfigured: Boolean(
        this.config.get<string>('GOOGLE_CLIENT_ID')?.trim() &&
          this.config.get<string>('GOOGLE_CLIENT_SECRET')?.trim(),
      ),
      githubConfigured: this.githubOAuth.isConfigured(),
      connections: connections.map((connection) =>
        this.toStatus(connection, user.id),
      ),
    };
  }

  /**
   * Sensitive Google scopes are personal-only. Remove any legacy
   * organization-scoped connector rows (and their mirrored files).
   */
  async purgeOrganizationScopedConnections(organizationId: string) {
    const orgConnections = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.findMany({
        where: {
          organizationId,
          scope: ConnectorScope.ORGANIZATION,
        },
      }),
    );
    for (const connection of orgConnections) {
      await this.revokeConnectionTokens(connection);
      await this.deleteConnectionAndFiles(organizationId, connection.id);
    }
    return { purged: orgConnections.length };
  }

  async startGoogleConnect(
    organizationId: string,
    user: AuthUser,
    plugins: ConnectorProvider[] = [ConnectorProvider.GOOGLE_DRIVE],
  ) {
    this.oauth.assertGoogleConfigured();

    const normalized = this.oauth.normalizePlugins(plugins);
    const state = this.oauth.signState({
      organizationId,
      userId: user.id,
      plugins: normalized,
      scope: ConnectorScope.USER,
    });
    const redirectUri = this.oauth.getRedirectUri();
    const { url } = this.googleOAuth.getAuthUrl({
      state,
      redirectUri,
      plugins: normalized,
    });
    return { url };
  }

  async handleGoogleCallback(code: string | undefined, stateRaw: string | undefined) {
    if (!code || !stateRaw) {
      throw new BadRequestException('Missing OAuth code or state');
    }
    this.oauth.assertGoogleConfigured();
    const state = this.oauth.verifyState(stateRaw);
    const plugins = state.plugins.filter(isGoogleLiveProvider);
    if (plugins.length === 0) {
      throw new BadRequestException('Unexpected connector provider');
    }

    // Force personal connections even if an old OAuth state carried ORGANIZATION.
    const scope = ConnectorScope.USER;
    const tokens = await this.googleOAuth.exchangeCode({
      code,
      redirectUri: this.oauth.getRedirectUri(),
    });

    const ownerUserId = assertScopeUserId(scope, state.userId);
    for (const provider of plugins) {
      await this.upsertConnection({
        organizationId: state.organizationId,
        userId: ownerUserId,
        connectedById: state.userId,
        provider,
        scope,
        tokens,
      });
    }

    await this.audit.record({
      organizationId: state.organizationId,
      actorId: state.userId,
      action: 'connector.connected',
      details: {
        providers: plugins,
        scope,
      },
    });

    const connected = plugins
      .map((p) => p.toLowerCase().replace('google_', ''))
      .join(',');
    return {
      redirectTo: `${this.oauth.getWebConnectorsUrl()}?connected=${encodeURIComponent(connected)}`,
    };
  }

  /** Resolve the caller's personal ACTIVE Google plugin connection for chat tools. */
  async resolvePluginConnection(
    organizationId: string,
    userId: string,
    provider: ConnectorProvider,
  ) {
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.findFirst({
        where: {
          organizationId,
          provider,
          status: ConnectorConnectionStatus.ACTIVE,
          scope: ConnectorScope.USER,
          userId,
        },
        orderBy: { connectedAt: 'desc' },
      }),
    );
  }

  async listActiveGooglePlugins(organizationId: string, userId: string) {
    return this.listActiveLivePlugins(organizationId, userId);
  }

  /**
   * Live GitHub App permissions for the caller's personal connection.
   * Cached on ConnectorConnection.config for one hour; refreshed on connect.
   */
  async getGithubCapabilities(
    organizationId: string,
    userId: string,
  ): Promise<(GithubCapabilities & { allowedTools: GithubToolName[] }) | null> {
    const connection = await this.resolvePluginConnection(
      organizationId,
      userId,
      ConnectorProvider.GITHUB,
    );
    if (!connection) return null;

    const cached = parseGithubCapabilitiesCache(connection.config);
    if (cached && isGithubCapabilitiesFresh(cached)) {
      return {
        ...cached,
        allowedTools: [...toolsAllowedByPermissions(cached)],
      };
    }

    try {
      const refreshed = await this.refreshGithubCapabilities(
        organizationId,
        userId,
      );
      return refreshed;
    } catch (error) {
      this.logger.warn(
        `GitHub capabilities fetch failed. ${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
      try {
        const connection = await this.resolvePluginConnection(
          organizationId,
          userId,
          ConnectorProvider.GITHUB,
        );
        if (connection) {
          const token = await this.getValidAccessToken(connection);
          const scopes = await this.githubAdapter.getOAuthScopes(token);
          const oauth = oauthCapabilitiesFromScopes(scopes);
          return {
            ...oauth,
            allowedTools: [...toolsAllowedByPermissions(oauth)],
          };
        }
      } catch (scopeError) {
        this.logger.warn(
          `GitHub OAuth scope probe failed; using read-only fallback. ${
            scopeError instanceof Error ? scopeError.message : 'unknown'
          }`,
        );
      }
      const fallback = fallbackGithubCapabilities();
      return {
        ...fallback,
        allowedTools: [...toolsAllowedByPermissions(fallback)],
      };
    }
  }

  async refreshGithubCapabilities(
    organizationId: string,
    userId: string,
  ): Promise<GithubCapabilities & { allowedTools: GithubToolName[] }> {
    const connection = await this.resolvePluginConnection(
      organizationId,
      userId,
      ConnectorProvider.GITHUB,
    );
    if (!connection) {
      const fallback = fallbackGithubCapabilities();
      return {
        ...fallback,
        allowedTools: [...toolsAllowedByPermissions(fallback)],
      };
    }

    const accessToken = await this.getValidAccessToken(connection);
    let capabilities: GithubCapabilities;
    try {
      const installations =
        await this.githubAdapter.listUserInstallations(accessToken);
      capabilities =
        installations.length === 0
          ? fallbackGithubCapabilities()
          : {
              fetchedAt: new Date().toISOString(),
              permissions: mergeGithubPermissions(installations),
              installationIds: installations.map((row) => row.id),
              source: 'live',
              probeVersion: GITHUB_CAPABILITIES_PROBE_VERSION,
            };
    } catch (error) {
      if (!isNotGithubAppInstallationsError(error)) throw error;
      this.logger.warn(
        'GitHub token is not a GitHub App user token; mapping classic OAuth scopes instead of locking writes.',
      );
      const scopes = await this.githubAdapter.getOAuthScopes(accessToken);
      this.logger.warn(
        `GitHub OAuth scopes for capability map: ${scopes.join(', ') || '(none)'}`,
      );
      capabilities = oauthCapabilitiesFromScopes(scopes);
    }

    const previous =
      connection.config &&
      typeof connection.config === 'object' &&
      !Array.isArray(connection.config)
        ? (connection.config as Record<string, unknown>)
        : { mode: 'live' };

    await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.update({
        where: { id: connection.id },
        data: {
          config: {
            ...previous,
            githubCapabilities: capabilities,
          } as Prisma.InputJsonValue,
          updatedAt: new Date(),
        },
      }),
    );

    if (capabilities.source === 'fallback') {
      this.logger.warn(
        'GitHub App returned no installations for the connected user; using read-only tool fallback.',
      );
    }

    return {
      ...capabilities,
      allowedTools: [...toolsAllowedByPermissions(capabilities)],
    };
  }

  /** Active user-scoped live connectors (Google plugins + GitHub). */
  async listActiveLivePlugins(organizationId: string, userId: string) {
    const rows = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.findMany({
        where: {
          organizationId,
          status: ConnectorConnectionStatus.ACTIVE,
          provider: {
            in: [...GOOGLE_LIVE_PROVIDERS, ConnectorProvider.GITHUB],
          },
          scope: ConnectorScope.USER,
          userId,
        },
        select: { provider: true },
      }),
    );
    return [...new Set(rows.map((row) => row.provider))];
  }

  async startGithubConnect(organizationId: string, user: AuthUser) {
    if (!this.githubOAuth.isConfigured()) {
      throw new ServiceUnavailableException(
        'GitHub connector is not configured on this server',
      );
    }
    const state = this.oauth.signGithubState({
      organizationId,
      userId: user.id,
      scope: ConnectorScope.USER,
    });
    const redirectUri = this.githubOAuth.getRedirectUri();
    const { url } = this.githubOAuth.getAuthUrl({ state, redirectUri });
    return { url };
  }

  async handleGithubCallback(
    code: string | undefined,
    stateRaw: string | undefined,
  ) {
    if (!code || !stateRaw) {
      throw new BadRequestException('Missing OAuth code or state');
    }
    if (!this.githubOAuth.isConfigured()) {
      throw new BadRequestException(
        'GitHub connector is not configured on this server',
      );
    }
    const state = this.oauth.verifyGithubState(stateRaw);
    const scope = ConnectorScope.USER;
    const tokens = await this.githubOAuth.exchangeCode({
      code,
      redirectUri: this.githubOAuth.getRedirectUri(),
    });
    const ownerUserId = assertScopeUserId(scope, state.userId);
    await this.upsertConnection({
      organizationId: state.organizationId,
      userId: ownerUserId,
      connectedById: state.userId,
      provider: ConnectorProvider.GITHUB,
      scope,
      tokens,
    });
    try {
      if (ownerUserId) {
        await this.refreshGithubCapabilities(state.organizationId, ownerUserId);
      }
    } catch (error) {
      this.logger.warn(
        `GitHub capabilities refresh after connect failed: ${
          error instanceof Error ? error.message : 'unknown'
        }`,
      );
    }
    await this.audit.record({
      organizationId: state.organizationId,
      actorId: state.userId,
      action: 'connector.connected',
      details: {
        providers: [ConnectorProvider.GITHUB],
        scope,
      },
    });
    return {
      redirectTo: `${this.oauth.getWebConnectorsUrl()}?connected=github`,
    };
  }

  async listFolders(organizationId: string, user: AuthUser, connectionId: string) {
    const connection = await this.requireManageableConnection(
      organizationId,
      user,
      connectionId,
    );
    const accessToken = await this.getValidAccessToken(connection);
    const adapter = this.registry.get(connection.provider);
    return { folders: await adapter.listFolders(accessToken) };
  }

  async updateFolders(
    organizationId: string,
    user: AuthUser,
    connectionId: string,
    folders: Array<{ id: string; name: string }>,
  ) {
    const connection = await this.requireManageableConnection(
      organizationId,
      user,
      connectionId,
    );
    const previous = parseDriveConfig(connection.config);
    const config = {
      folders: folders.slice(0, 50),
      needsFullSync: true,
      changesPageToken: null,
      scopedFolderIds: [] as string[],
      syncStartedAt: previous.syncStartedAt ?? null,
    };
    await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.update({
        where: { id: connection.id },
        data: {
          config,
          syncCursor: '0',
          lastError: null,
          updatedAt: new Date(),
        },
      }),
    );
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'connector.folders_updated',
      details: {
        connectionId: connection.id,
        folderCount: config.folders.length,
      },
    });
    return this.getStatus(organizationId, user, connection.id);
  }

  async getPickerSession(
    organizationId: string,
    user: AuthUser,
    connectionId: string,
  ) {
    const connection = await this.requireManageableConnection(
      organizationId,
      user,
      connectionId,
    );
    const accessToken = await this.getValidAccessToken(connection);
    const clientId = this.config.get<string>('GOOGLE_CLIENT_ID')?.trim() ?? '';
    const apiKey =
      this.config.get<string>('GOOGLE_API_KEY')?.trim() ||
      this.config.get<string>('NEXT_PUBLIC_GOOGLE_API_KEY')?.trim() ||
      '';
    return {
      accessToken,
      clientId,
      developerKey: apiKey,
      appId: clientId.split('-')[0] ?? '',
    };
  }

  /**
   * Legacy folder sync scheduler — disabled.
   * Google plugins are live chat tools; nothing is mirrored into the file library.
   */
  async enqueueScheduledSyncs(): Promise<number> {
    return 0;
  }

  async purgeUserConnectorData(organizationId: string, userId: string) {
    const connections = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.findMany({
        where: {
          organizationId,
          scope: ConnectorScope.USER,
          userId,
        },
      }),
    );
    for (const connection of connections) {
      await this.revokeConnectionTokens(connection);
      await this.deleteConnectionAndFiles(organizationId, connection.id);
    }
    return { purged: connections.length };
  }

  async enqueueSync() {
    throw new BadRequestException(
      'Folder sync is retired. Google plugins work live in chat — reconnect Drive, Gmail, or Calendar if needed.',
    );
  }

  async disconnect(
    organizationId: string,
    user: AuthUser,
    connectionId: string,
  ) {
    const connection = await this.requireManageableConnection(
      organizationId,
      user,
      connectionId,
    );

    await this.revokeConnectionTokens(connection);
    await this.deleteConnectionAndFiles(organizationId, connection.id);

    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'connector.disconnected',
      details: {
        connectionId: connection.id,
        provider: connection.provider,
        scope: connection.scope,
      },
    });
    return { ok: true };
  }

  /** Remove StoredFiles linked to stale ConnectorItems (delete sync). */
  async pruneStaleItems(
    organizationId: string,
    connectionId: string,
    seenBefore: Date,
  ) {
    const stale = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorItem.findMany({
        where: {
          connectionId,
          organizationId,
          lastSeenAt: { lt: seenBefore },
        },
        select: { id: true, storedFileId: true },
      }),
    );
    if (stale.length === 0) return { removed: 0 };

    const fileIds = stale
      .map((item) => item.storedFileId)
      .filter((id): id is string => Boolean(id));

    const removedKeys = await this.prisma.withTenant(
      organizationId,
      async (tx) => {
        const files = fileIds.length
          ? await tx.storedFile.findMany({
              where: { id: { in: fileIds }, organizationId },
              select: { id: true, sizeBytes: true, storageKey: true },
            })
          : [];
        if (files.length) {
          const bytes = files.reduce(
            (sum, file) => sum + BigInt(file.sizeBytes),
            0n,
          );
          await tx.storedFile.deleteMany({
            where: { id: { in: files.map((file) => file.id) } },
          });
          await tx.$executeRaw`
            UPDATE "Organization"
            SET "storageBytesUsed" = GREATEST(0, "storageBytesUsed" - ${bytes}),
                "storedFileCount" = GREATEST(0, "storedFileCount" - ${files.length})
            WHERE "id" = ${organizationId}
          `;
        }
        await tx.connectorItem.deleteMany({
          where: { id: { in: stale.map((item) => item.id) } },
        });
        return files.map((file) => file.storageKey);
      },
    );
    await Promise.all(
      removedKeys.map((key) =>
        this.storage.remove(key).catch(() => undefined),
      ),
    );
    return { removed: stale.length };
  }

  async deleteConnectionAndFiles(organizationId: string, connectionId: string) {
    const removedKeys = await this.prisma.withTenant(
      organizationId,
      async (tx) => {
        const files = await tx.storedFile.findMany({
          where: { sourceConnectionId: connectionId, organizationId },
          select: { id: true, sizeBytes: true, storageKey: true },
        });
        if (files.length) {
          const bytes = files.reduce(
            (sum, file) => sum + BigInt(file.sizeBytes),
            0n,
          );
          await tx.storedFile.deleteMany({
            where: { id: { in: files.map((file) => file.id) } },
          });
          await tx.$executeRaw`
            UPDATE "Organization"
            SET "storageBytesUsed" = GREATEST(0, "storageBytesUsed" - ${bytes}),
                "storedFileCount" = GREATEST(0, "storedFileCount" - ${files.length})
            WHERE "id" = ${organizationId}
          `;
        }
        await tx.connectorConnection.delete({ where: { id: connectionId } });
        return files.map((file) => file.storageKey);
      },
    );
    await Promise.all(
      removedKeys.map((key) =>
        this.storage.remove(key).catch(() => undefined),
      ),
    );
  }

  async revokeConnectionTokens(connection: {
    provider: ConnectorProvider;
    accessTokenCiphertext: string;
    accessTokenIv: string;
    refreshTokenCiphertext: string | null;
    refreshTokenIv: string | null;
  }) {
    const adapter = this.registry.get(connection.provider);
    if (!adapter.revokeToken) return;
    try {
      if (connection.refreshTokenCiphertext && connection.refreshTokenIv) {
        const refresh = this.encryption.decrypt({
          ciphertext: connection.refreshTokenCiphertext,
          iv: connection.refreshTokenIv,
        });
        await adapter.revokeToken(refresh);
      }
      const access = this.encryption.decrypt({
        ciphertext: connection.accessTokenCiphertext,
        iv: connection.accessTokenIv,
      });
      await adapter.revokeToken(access);
    } catch {
      // Best-effort revoke; local cleanup still proceeds.
    }
  }

  async getValidAccessToken(
    connection: {
      id: string;
      organizationId: string;
      userId?: string | null;
      provider: ConnectorProvider;
      accessTokenCiphertext: string;
      accessTokenIv: string;
      refreshTokenCiphertext: string | null;
      refreshTokenIv: string | null;
      tokenExpiresAt: Date | null;
    },
    options?: { forceRefresh?: boolean },
  ) {
    const accessToken = this.encryption.decrypt({
      ciphertext: connection.accessTokenCiphertext,
      iv: connection.accessTokenIv,
    });
    // GitHub classic user tokens may omit expiry; treat those as valid until 401.
    // Google (and GitHub App expiring tokens) without expiry are treated as stale.
    const missingExpiryIsStale = !isGithubProvider(connection.provider);
    const expiresSoon =
      options?.forceRefresh === true ||
      (connection.tokenExpiresAt
        ? connection.tokenExpiresAt.getTime() < Date.now() + 60_000
        : missingExpiryIsStale);
    if (!expiresSoon) return accessToken;

    if (!connection.refreshTokenCiphertext || !connection.refreshTokenIv) {
      await this.markNeedsReauth(connection.organizationId, connection.id);
      throw new ConflictException(this.reauthMessage(connection.provider));
    }

    const refreshToken = this.encryption.decrypt({
      ciphertext: connection.refreshTokenCiphertext,
      iv: connection.refreshTokenIv,
    });
    try {
      const adapter = this.registry.get(connection.provider);
      const refreshed = await adapter.refreshAccessToken(refreshToken);
      // Multi-plugin connect stores the same OAuth grant on Drive/Gmail/Calendar
      // rows — keep sibling tokens in sync so one refresh doesn't leave others stale.
      if (connection.userId && isGoogleLiveProvider(connection.provider)) {
        await this.persistTokensForGoogleUser(
          connection.organizationId,
          connection.userId,
          refreshed,
        );
      } else {
        await this.persistTokens(
          connection.organizationId,
          connection.id,
          refreshed,
        );
      }
      return refreshed.accessToken;
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : 'Token refresh failed';
      if (connection.userId && isGoogleLiveProvider(connection.provider)) {
        await this.markGoogleUserNeedsReauth(
          connection.organizationId,
          connection.userId,
          detail,
        );
      } else {
        await this.markNeedsReauth(
          connection.organizationId,
          connection.id,
          detail,
        );
      }
      throw new ConflictException(this.reauthMessage(connection.provider));
    }
  }

  private reauthMessage(provider: ConnectorProvider) {
    const label =
      provider === ConnectorProvider.GOOGLE_GMAIL
        ? 'Gmail'
        : provider === ConnectorProvider.GOOGLE_CALENDAR
          ? 'Google Calendar'
          : provider === ConnectorProvider.GOOGLE_DRIVE
            ? 'Google Drive'
            : provider === ConnectorProvider.GITHUB
              ? 'GitHub'
              : 'Google';
    return `${label} session expired. Open Connectors and reconnect ${label}.`;
  }

  private async upsertConnection(input: {
    organizationId: string;
    userId: string | null;
    connectedById: string;
    provider: ConnectorProvider;
    scope: ConnectorScope;
    tokens: ConnectorOAuthTokens;
  }) {
    if (!input.tokens.accessToken) {
      throw new BadRequestException('OAuth did not return an access token');
    }
    const access = this.encryption.encrypt(input.tokens.accessToken);
    const refresh = input.tokens.refreshToken
      ? this.encryption.encrypt(input.tokens.refreshToken)
      : null;

    if (!input.userId) {
      throw new BadRequestException('Connectors require a personal user owner');
    }

    await this.prisma.withTenant(input.organizationId, async (tx) => {
      const existing = await tx.connectorConnection.findFirst({
        where: {
          organizationId: input.organizationId,
          provider: input.provider,
          scope: ConnectorScope.USER,
          userId: input.userId!,
        },
      });

      const data = {
        status: ConnectorConnectionStatus.ACTIVE,
        accessTokenCiphertext: access.ciphertext,
        accessTokenIv: access.iv,
        refreshTokenCiphertext:
          refresh?.ciphertext ?? existing?.refreshTokenCiphertext ?? null,
        refreshTokenIv: refresh?.iv ?? existing?.refreshTokenIv ?? null,
        tokenExpiresAt: input.tokens.expiresAt ?? null,
        externalAccountId: input.tokens.externalAccountId ?? null,
        externalAccountEmail: input.tokens.externalAccountEmail ?? null,
        lastError: null,
        connectedById: input.connectedById,
        connectedAt: new Date(),
        updatedAt: new Date(),
      };

      if (existing) {
        await tx.connectorConnection.update({
          where: { id: existing.id },
          data,
        });
        return;
      }

      await tx.connectorConnection.create({
        data: {
          organizationId: input.organizationId,
          userId: input.userId,
          provider: input.provider,
          scope: ConnectorScope.USER,
          config: { mode: 'live' },
          ...data,
        },
      });
    });
  }

  private async persistTokens(
    organizationId: string,
    connectionId: string,
    tokens: ConnectorOAuthTokens,
  ) {
    const data = this.tokenUpdateData(tokens);
    await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.update({
        where: { id: connectionId },
        data,
      }),
    );
  }

  private async persistTokensForGoogleUser(
    organizationId: string,
    userId: string,
    tokens: ConnectorOAuthTokens,
  ) {
    const data = this.tokenUpdateData(tokens);
    await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.updateMany({
        where: {
          organizationId,
          userId,
          scope: ConnectorScope.USER,
          provider: { in: [...GOOGLE_LIVE_PROVIDERS] },
        },
        data,
      }),
    );
  }

  private tokenUpdateData(tokens: ConnectorOAuthTokens) {
    const access = this.encryption.encrypt(tokens.accessToken);
    const refresh = tokens.refreshToken
      ? this.encryption.encrypt(tokens.refreshToken)
      : null;
    return {
      accessTokenCiphertext: access.ciphertext,
      accessTokenIv: access.iv,
      ...(refresh
        ? {
            refreshTokenCiphertext: refresh.ciphertext,
            refreshTokenIv: refresh.iv,
          }
        : {}),
      tokenExpiresAt: tokens.expiresAt ?? null,
      status: ConnectorConnectionStatus.ACTIVE,
      lastError: null,
      updatedAt: new Date(),
    };
  }

  private async markNeedsReauth(
    organizationId: string,
    connectionId: string,
    message?: string,
  ) {
    await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.update({
        where: { id: connectionId },
        data: {
          status: ConnectorConnectionStatus.NEEDS_REAUTH,
          lastError: message?.slice(0, 500) ?? 'Reauthentication required',
          updatedAt: new Date(),
        },
      }),
    );
  }

  private async markGoogleUserNeedsReauth(
    organizationId: string,
    userId: string,
    message?: string,
  ) {
    await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.updateMany({
        where: {
          organizationId,
          userId,
          scope: ConnectorScope.USER,
          provider: { in: [...GOOGLE_LIVE_PROVIDERS] },
        },
        data: {
          status: ConnectorConnectionStatus.NEEDS_REAUTH,
          lastError: message?.slice(0, 500) ?? 'Reauthentication required',
          updatedAt: new Date(),
        },
      }),
    );
  }

  private async requireManageableConnection(
    organizationId: string,
    user: AuthUser,
    connectionId: string,
  ) {
    const connection = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.findFirst({
        where: {
          id: connectionId,
          organizationId,
          scope: ConnectorScope.USER,
          userId: user.id,
        },
      }),
    );
    if (!connection) throw new NotFoundException('Connector not found');
    return connection;
  }

  private async getStatus(
    organizationId: string,
    user: AuthUser,
    connectionId: string,
  ) {
    const connection = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.findFirst({
        where: {
          id: connectionId,
          organizationId,
          scope: ConnectorScope.USER,
          userId: user.id,
        },
        include: {
          connectedBy: { select: { name: true } },
          syncJobs: {
            where: {
              status: {
                in: [
                  ConnectorSyncJobStatus.PENDING,
                  ConnectorSyncJobStatus.PROCESSING,
                  ConnectorSyncJobStatus.RETRY,
                ],
              },
            },
            take: 1,
            select: { id: true },
          },
        },
      }),
    );
    if (!connection) throw new NotFoundException('Connector not found');
    return this.toStatus(connection, user.id);
  }

  private toStatus(
    connection: {
      id: string;
      provider: ConnectorProvider;
      scope: ConnectorScope;
      status: ConnectorConnectionStatus;
      externalAccountEmail: string | null;
      config: Prisma.JsonValue | null;
      lastSyncedAt: Date | null;
      lastError: string | null;
      connectedAt: Date;
      userId: string | null;
      connectedBy: { name: string } | null;
      syncJobs: { id: string }[];
    },
    viewerUserId: string,
  ): ConnectorConnectionStatusDto {
    return {
      id: connection.id,
      provider: connection.provider,
      scope: connection.scope,
      status: connection.status,
      externalAccountEmail: connection.externalAccountEmail,
      folders: parseDriveConfig(connection.config).folders,
      lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
      lastError: connection.lastError,
      connectedAt: connection.connectedAt.toISOString(),
      connectedByName: connection.connectedBy?.name ?? null,
      userId: connection.userId,
      canManage: connection.userId === viewerUserId,
      pendingSync: false,
      mode: 'live',
    };
  }
}
