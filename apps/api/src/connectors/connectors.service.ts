import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectorConnectionStatus,
  ConnectorProvider,
  ConnectorScope,
  ConnectorSyncJobStatus,
  MembershipRole,
  type Prisma,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { getActiveMembership } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { EncryptionService } from '../common/crypto/encryption.service';
import { PrismaService } from '../database/prisma.service';
import { StorageService } from '../files/storage.service';
import {
  assertScopeUserId,
  parseDriveConfig,
  type ConnectorOAuthTokens,
} from './connector.adapter';
import { ConnectorOAuthService } from './oauth.service';
import { ConnectorRegistry } from './registry';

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
};

@Injectable()
export class ConnectorsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly oauth: ConnectorOAuthService,
    private readonly registry: ConnectorRegistry,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
  ) {}

  async list(organizationId: string, user: AuthUser) {
    const isAdmin = getActiveMembership(user)?.role === MembershipRole.ADMIN;
    const connections = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.findMany({
        where: {
          organizationId,
          OR: [
            { scope: ConnectorScope.ORGANIZATION },
            { scope: ConnectorScope.USER, userId: user.id },
          ],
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
        orderBy: [{ scope: 'asc' }, { connectedAt: 'desc' }],
      }),
    );

    return {
      providers: this.registry.listProviders(),
      googleConfigured: Boolean(
        this.config.get<string>('GOOGLE_CLIENT_ID')?.trim() &&
          this.config.get<string>('GOOGLE_CLIENT_SECRET')?.trim(),
      ),
      connections: connections.map((connection) =>
        this.toStatus(connection, user.id, isAdmin),
      ),
    };
  }

  async startGoogleConnect(
    organizationId: string,
    user: AuthUser,
    scope: ConnectorScope,
  ) {
    this.oauth.assertGoogleConfigured();
    const isAdmin = getActiveMembership(user)?.role === MembershipRole.ADMIN;
    if (scope === ConnectorScope.ORGANIZATION && !isAdmin) {
      throw new ForbiddenException(
        'Only organization admins can connect shared Google Drive',
      );
    }

    const adapter = this.registry.get(ConnectorProvider.GOOGLE_DRIVE);
    const state = this.oauth.signState({
      organizationId,
      userId: user.id,
      provider: ConnectorProvider.GOOGLE_DRIVE,
      scope,
    });
    const redirectUri = this.oauth.getRedirectUri();
    const { url } = adapter.getAuthUrl({ state, redirectUri });
    return { url };
  }

  async handleGoogleCallback(code: string | undefined, stateRaw: string | undefined) {
    if (!code || !stateRaw) {
      throw new BadRequestException('Missing OAuth code or state');
    }
    this.oauth.assertGoogleConfigured();
    const state = this.oauth.verifyState(stateRaw);
    if (state.provider !== ConnectorProvider.GOOGLE_DRIVE) {
      throw new BadRequestException('Unexpected connector provider');
    }

    const adapter = this.registry.get(ConnectorProvider.GOOGLE_DRIVE);
    const tokens = await adapter.exchangeCode({
      code,
      redirectUri: this.oauth.getRedirectUri(),
    });
    if (!tokens.refreshToken) {
      // Still allow connect if Google omitted refresh (already granted); mark needs reauth if refresh missing on new connect
    }

    const ownerUserId = assertScopeUserId(state.scope, state.userId);
    await this.upsertConnection({
      organizationId: state.organizationId,
      userId: ownerUserId,
      connectedById: state.userId,
      provider: ConnectorProvider.GOOGLE_DRIVE,
      scope: state.scope,
      tokens,
    });

    await this.audit.record({
      organizationId: state.organizationId,
      actorId: state.userId,
      action: 'connector.connected',
      details: {
        provider: ConnectorProvider.GOOGLE_DRIVE,
        scope: state.scope,
      },
    });

    return {
      redirectTo: `${this.oauth.getWebConnectorsUrl()}?connected=google-drive&scope=${state.scope.toLowerCase()}`,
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
    const config = { folders: folders.slice(0, 50) };
    await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.update({
        where: { id: connection.id },
        data: {
          config,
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

  async enqueueSync(
    organizationId: string,
    user: AuthUser,
    connectionId: string,
  ) {
    const connection = await this.requireManageableConnection(
      organizationId,
      user,
      connectionId,
    );
    const folders = parseDriveConfig(connection.config).folders;
    if (folders.length === 0) {
      throw new BadRequestException(
        'Select at least one Drive folder before syncing',
      );
    }
    if (connection.status === ConnectorConnectionStatus.NEEDS_REAUTH) {
      throw new ConflictException(
        'Reconnect Google Drive before syncing this connection',
      );
    }

    const existing = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorSyncJob.findFirst({
        where: {
          connectionId: connection.id,
          status: {
            in: [
              ConnectorSyncJobStatus.PENDING,
              ConnectorSyncJobStatus.PROCESSING,
              ConnectorSyncJobStatus.RETRY,
            ],
          },
        },
        select: { id: true },
      }),
    );
    if (existing) {
      return { ok: true, jobId: existing.id, alreadyQueued: true };
    }

    const job = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorSyncJob.create({
        data: {
          connectionId: connection.id,
          organizationId,
          status: ConnectorSyncJobStatus.PENDING,
        },
        select: { id: true },
      }),
    );
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'connector.sync_enqueued',
      details: { connectionId: connection.id, jobId: job.id },
    });
    return { ok: true, jobId: job.id, alreadyQueued: false };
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

    const removedKeys = await this.prisma.withTenant(
      organizationId,
      async (tx) => {
        const files = await tx.storedFile.findMany({
          where: { sourceConnectionId: connection.id, organizationId },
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
        await tx.connectorConnection.delete({ where: { id: connection.id } });
        return files.map((file) => file.storageKey);
      },
    );
    await Promise.all(
      removedKeys.map((key) =>
        this.storage.remove(key).catch(() => undefined),
      ),
    );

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

  async getValidAccessToken(connection: {
    id: string;
    organizationId: string;
    provider: ConnectorProvider;
    accessTokenCiphertext: string;
    accessTokenIv: string;
    refreshTokenCiphertext: string | null;
    refreshTokenIv: string | null;
    tokenExpiresAt: Date | null;
  }) {
    const accessToken = this.encryption.decrypt({
      ciphertext: connection.accessTokenCiphertext,
      iv: connection.accessTokenIv,
    });
    const expiresSoon =
      connection.tokenExpiresAt &&
      connection.tokenExpiresAt.getTime() < Date.now() + 60_000;
    if (!expiresSoon) return accessToken;

    if (!connection.refreshTokenCiphertext || !connection.refreshTokenIv) {
      await this.markNeedsReauth(connection.organizationId, connection.id);
      throw new ConflictException(
        'Google Drive session expired. Reconnect the connector.',
      );
    }

    const refreshToken = this.encryption.decrypt({
      ciphertext: connection.refreshTokenCiphertext,
      iv: connection.refreshTokenIv,
    });
    try {
      const adapter = this.registry.get(connection.provider);
      const refreshed = await adapter.refreshAccessToken(refreshToken);
      await this.persistTokens(
        connection.organizationId,
        connection.id,
        refreshed,
      );
      return refreshed.accessToken;
    } catch (error) {
      await this.markNeedsReauth(
        connection.organizationId,
        connection.id,
        error instanceof Error ? error.message : 'Token refresh failed',
      );
      throw new ConflictException(
        'Google Drive session expired. Reconnect the connector.',
      );
    }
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

    await this.prisma.withTenant(input.organizationId, async (tx) => {
      const existing =
        input.scope === ConnectorScope.ORGANIZATION
          ? await tx.connectorConnection.findFirst({
              where: {
                organizationId: input.organizationId,
                provider: input.provider,
                scope: ConnectorScope.ORGANIZATION,
              },
            })
          : await tx.connectorConnection.findFirst({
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
        refreshTokenCiphertext: refresh?.ciphertext ?? existing?.refreshTokenCiphertext ?? null,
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
          scope: input.scope,
          config: { folders: [] },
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
    const access = this.encryption.encrypt(tokens.accessToken);
    const refresh = tokens.refreshToken
      ? this.encryption.encrypt(tokens.refreshToken)
      : null;
    await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.update({
        where: { id: connectionId },
        data: {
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
        },
      }),
    );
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

  private async requireManageableConnection(
    organizationId: string,
    user: AuthUser,
    connectionId: string,
  ) {
    const isAdmin = getActiveMembership(user)?.role === MembershipRole.ADMIN;
    const connection = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.findFirst({
        where: { id: connectionId, organizationId },
      }),
    );
    if (!connection) throw new NotFoundException('Connector not found');
    if (connection.scope === ConnectorScope.ORGANIZATION && !isAdmin) {
      throw new ForbiddenException(
        'Only organization admins can manage the shared Drive connection',
      );
    }
    if (
      connection.scope === ConnectorScope.USER &&
      connection.userId !== user.id &&
      !isAdmin
    ) {
      throw new ForbiddenException('You cannot manage this connector');
    }
    return connection;
  }

  private async getStatus(
    organizationId: string,
    user: AuthUser,
    connectionId: string,
  ) {
    const isAdmin = getActiveMembership(user)?.role === MembershipRole.ADMIN;
    const connection = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorConnection.findFirst({
        where: { id: connectionId, organizationId },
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
    return this.toStatus(connection, user.id, isAdmin);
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
    isAdmin: boolean,
  ): ConnectorConnectionStatusDto {
    const canManage =
      connection.scope === ConnectorScope.ORGANIZATION
        ? isAdmin
        : connection.userId === viewerUserId || isAdmin;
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
      canManage,
      pendingSync: connection.syncJobs.length > 0,
    };
  }
}
