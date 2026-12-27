import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectorConnectionStatus,
  ConnectorSyncJobStatus,
  FileVisibility,
  ConnectorScope,
  type Prisma,
} from '@contexual/database';
import { PrismaService } from '../database/prisma.service';
import { FilesService } from '../files/files.service';
import {
  parseDriveConfig,
  type ConnectorRemoteFile,
  type DriveConnectionConfig,
} from './connector.adapter';
import { ConnectorsService } from './connectors.service';
import { ConnectorRegistry } from './registry';

export type ClaimedConnectorJob = {
  id: string;
  connectionId: string;
  organizationId: string;
  attempts: number;
  maxAttempts: number;
};

const SYNC_BATCH_SIZE = 25;
const FOLDER_MIME = 'application/vnd.google-apps.folder';

@Injectable()
export class ConnectorSyncWorkerService {
  private readonly logger = new Logger(ConnectorSyncWorkerService.name);
  private readonly workerId = `${process.pid}-connector-${crypto.randomUUID()}`;
  private readonly staleLockMs: number;
  private readonly pollIntervalMs: number;
  private readonly scheduleMs: number;
  private stopping = false;
  private lastScheduleAt = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly connectors: ConnectorsService,
    private readonly registry: ConnectorRegistry,
    private readonly files: FilesService,
    private readonly config: ConfigService,
  ) {
    this.staleLockMs = Number(
      config.get<string>('FILE_JOB_STALE_LOCK_MS') || 10 * 60_000,
    );
    this.pollIntervalMs = Number(
      config.get<string>('CONNECTOR_SYNC_POLL_MS') ||
        config.get<string>('FILE_WORKER_POLL_MS') ||
        2_000,
    );
    this.scheduleMs = Number(
      config.get<string>('CONNECTOR_SCHEDULE_MS') || 900_000,
    );
  }

  stop() {
    this.stopping = true;
  }

  async run(): Promise<void> {
    this.logger.log(`Connector sync worker ${this.workerId} started`);
    while (!this.stopping) {
      await this.maybeEnqueueScheduled().catch((error: unknown) => {
        this.logger.error(
          'Connector schedule enqueue failed',
          error instanceof Error ? error.stack : String(error),
        );
      });
      const processed = await this.processNext().catch((error: unknown) => {
        this.logger.error(
          'Unexpected connector sync loop failure',
          error instanceof Error ? error.stack : String(error),
        );
        return false;
      });
      if (!processed) await delay(this.pollIntervalMs);
    }
  }

  async maybeEnqueueScheduled(): Promise<void> {
    const now = Date.now();
    if (now - this.lastScheduleAt < this.scheduleMs) return;
    this.lastScheduleAt = now;
    const count = await this.connectors.enqueueScheduledSyncs();
    if (count > 0) {
      this.logger.log(`Scheduled ${count} connector sync job(s)`);
    }
  }

  async processNext(): Promise<boolean> {
    const job = await this.claimNextJob();
    if (!job) return false;
    await this.processClaimedJob(job);
    return true;
  }

  async claimNextJob(): Promise<ClaimedConnectorJob | null> {
    const staleBefore = new Date(Date.now() - this.staleLockMs);
    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT set_config('app.file_worker', 'true', true)
      `;
      await tx.$executeRaw`
        UPDATE "ConnectorSyncJob"
        SET "status" = 'RETRY',
            "runAfter" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
            "lockedAt" = NULL,
            "lockedBy" = NULL,
            "lastErrorCode" = 'STALE_LOCK_RECOVERED',
            "lastErrorMessage" = 'A stale worker lock was recovered',
            "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        WHERE "status" = 'PROCESSING'
          AND "lockedAt" < ${staleBefore}
      `;
      return tx.$queryRaw<ClaimedConnectorJob[]>`
        WITH candidate AS (
          SELECT "id"
          FROM "ConnectorSyncJob"
          WHERE "status" IN ('PENDING', 'RETRY')
            AND "runAfter" <= CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
          ORDER BY "runAfter" ASC, "createdAt" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        UPDATE "ConnectorSyncJob" AS job
        SET "status" = 'PROCESSING',
            "attempts" = job."attempts" + 1,
            "lockedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
            "lockedBy" = ${this.workerId},
            "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM candidate
        WHERE job."id" = candidate."id"
        RETURNING job."id", job."connectionId", job."organizationId",
                  job."attempts", job."maxAttempts"
      `;
    });
    return rows[0] ?? null;
  }

  private async processClaimedJob(job: ClaimedConnectorJob): Promise<void> {
    const connection = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT set_config('app.file_worker', 'true', true)
      `;
      return tx.connectorConnection.findFirst({
        where: { id: job.connectionId },
      });
    });

    if (!connection) {
      await this.failJob(job, 'CONNECTION_MISSING', 'Connector was deleted', true);
      return;
    }

    try {
      const accessToken = await this.connectors.getValidAccessToken(connection);
      const adapter = this.registry.get(connection.provider);
      const driveConfig = parseDriveConfig(connection.config);
      const folderIds = driveConfig.folders.map((folder) => folder.id);
      if (folderIds.length === 0) {
        await this.completeJob(job, connection.organizationId, connection.id, {
          ...driveConfig,
          needsFullSync: false,
        });
        return;
      }

      const useIncremental =
        Boolean(driveConfig.changesPageToken) &&
        !driveConfig.needsFullSync &&
        Boolean(adapter.listChanges) &&
        connection.syncCursor === '0';

      if (useIncremental) {
        await this.processIncrementalSync(
          job,
          connection,
          accessToken,
          driveConfig,
        );
        return;
      }

      await this.processFullSync(job, connection, accessToken, driveConfig);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'Connector sync failed';
      const authFailure = /expired|reauth|401|invalid_grant/i.test(message);
      if (authFailure) {
        await this.prisma.$transaction(async (tx) => {
          await tx.$executeRaw`
            SELECT set_config('app.file_worker', 'true', true)
          `;
          await tx.connectorConnection.update({
            where: { id: connection.id },
            data: {
              status: ConnectorConnectionStatus.NEEDS_REAUTH,
              lastError: message.slice(0, 500),
              updatedAt: new Date(),
            },
          });
        });
      }
      await this.failJob(job, 'SYNC_FAILED', message, authFailure);
    }
  }

  private async processFullSync(
    job: ClaimedConnectorJob,
    connection: {
      id: string;
      organizationId: string;
      provider: import('@contexual/database').ConnectorProvider;
      scope: ConnectorScope;
      userId: string | null;
      connectedById: string | null;
      config: Prisma.JsonValue | null;
      syncCursor?: string | null;
    },
    accessToken: string,
    driveConfig: DriveConnectionConfig,
  ) {
    const adapter = this.registry.get(connection.provider);
    const folderIds = driveConfig.folders.map((folder) => folder.id);
    const syncCursor = connection.syncCursor ?? '0';
    const syncStartedAt =
      driveConfig.syncStartedAt ||
      (syncCursor === '0' ? new Date().toISOString() : driveConfig.syncStartedAt) ||
      new Date().toISOString();

    if (syncCursor === '0') {
      // Persist sync start for prune at end of full crawl.
      await this.patchConnectionConfig(connection.organizationId, connection.id, {
        ...driveConfig,
        syncStartedAt,
        needsFullSync: true,
      });
    }

    const listed = await adapter.listFilesInFolders(accessToken, folderIds);
    const remoteFiles = listed.files;
    const cursorOffset = Number(syncCursor || '0');
    const batch = remoteFiles.slice(cursorOffset, cursorOffset + SYNC_BATCH_SIZE);

    await this.ingestBatch(connection, accessToken, batch);

    const nextOffset = cursorOffset + batch.length;
    const done = nextOffset >= remoteFiles.length;

    if (!done) {
      await this.continueJob(job, connection.organizationId, connection.id, {
        ...driveConfig,
        scopedFolderIds: listed.scopedFolderIds,
        syncStartedAt,
        needsFullSync: true,
      }, String(nextOffset));
      return;
    }

    let changesPageToken = driveConfig.changesPageToken ?? null;
    if (adapter.getChangesStartToken) {
      changesPageToken = await adapter.getChangesStartToken(accessToken);
    }

    const seenBefore = new Date(syncStartedAt);
    await this.connectors.pruneStaleItems(
      connection.organizationId,
      connection.id,
      seenBefore,
    );

    await this.completeJob(job, connection.organizationId, connection.id, {
      folders: driveConfig.folders,
      scopedFolderIds: listed.scopedFolderIds,
      changesPageToken,
      needsFullSync: false,
      syncStartedAt: null,
    });
  }

  private async processIncrementalSync(
    job: ClaimedConnectorJob,
    connection: {
      id: string;
      organizationId: string;
      provider: import('@contexual/database').ConnectorProvider;
      scope: ConnectorScope;
      userId: string | null;
      connectedById: string | null;
      config: Prisma.JsonValue | null;
    },
    accessToken: string,
    driveConfig: DriveConnectionConfig,
  ) {
    const adapter = this.registry.get(connection.provider);
    if (!adapter.listChanges || !driveConfig.changesPageToken) {
      await this.processFullSync(job, connection, accessToken, {
        ...driveConfig,
        needsFullSync: true,
      });
      return;
    }

    const syncStartedAt = new Date().toISOString();
    const scoped = new Set(
      driveConfig.scopedFolderIds?.length
        ? driveConfig.scopedFolderIds
        : driveConfig.folders.map((folder) => folder.id),
    );

    const existingIds = new Set(
      (
        await this.prisma.withTenant(connection.organizationId, (tx) =>
          tx.connectorItem.findMany({
            where: { connectionId: connection.id },
            select: { externalId: true },
          }),
        )
      ).map((item) => item.externalId),
    );

    // Touch all current items so prune only removes true deletes from changes.
    await this.prisma.withTenant(connection.organizationId, (tx) =>
      tx.connectorItem.updateMany({
        where: { connectionId: connection.id },
        data: { lastSeenAt: new Date(syncStartedAt), updatedAt: new Date() },
      }),
    );

    let pageToken = driveConfig.changesPageToken;
    let guard = 0;
    const toIngest: ConnectorRemoteFile[] = [];
    const removedIds: string[] = [];

    while (pageToken && guard < 20) {
      guard += 1;
      const page = await adapter.listChanges(accessToken, pageToken);
      for (const change of page.changes) {
        if (change.removed) {
          if (existingIds.has(change.externalId)) {
            removedIds.push(change.externalId);
          }
          continue;
        }
        const file = change.file;
        if (!file) continue;
        if (file.mimeType === FOLDER_MIME) {
          const parents = file.parentIds ?? [];
          if (parents.some((parent) => scoped.has(parent))) {
            scoped.add(file.externalId);
          }
          continue;
        }
        const inScope =
          (file.parentIds ?? []).some((parent) => scoped.has(parent)) ||
          existingIds.has(file.externalId);
        if (!inScope) continue;
        toIngest.push(file);
      }
      if (page.newPageToken === pageToken) break;
      pageToken = page.newPageToken;
      if (!page.changes.length) break;
    }

    for (const removedId of removedIds) {
      await this.prisma.withTenant(connection.organizationId, async (tx) => {
        const item = await tx.connectorItem.findUnique({
          where: {
            connectionId_externalId: {
              connectionId: connection.id,
              externalId: removedId,
            },
          },
        });
        if (!item) return;
        // Mark older than sync start so prune picks it up.
        await tx.connectorItem.update({
          where: { id: item.id },
          data: {
            lastSeenAt: new Date(Date.parse(syncStartedAt) - 1000),
            updatedAt: new Date(),
          },
        });
      });
    }

    await this.ingestBatch(connection, accessToken, toIngest);

    await this.connectors.pruneStaleItems(
      connection.organizationId,
      connection.id,
      new Date(syncStartedAt),
    );

    await this.completeJob(job, connection.organizationId, connection.id, {
      folders: driveConfig.folders,
      scopedFolderIds: [...scoped],
      changesPageToken: pageToken,
      needsFullSync: false,
      syncStartedAt: null,
    });
  }

  private async ingestBatch(
    connection: {
      id: string;
      organizationId: string;
      scope: ConnectorScope;
      userId: string | null;
      connectedById: string | null;
      provider: import('@contexual/database').ConnectorProvider;
    },
    accessToken: string,
    batch: ConnectorRemoteFile[],
  ) {
    const adapter = this.registry.get(connection.provider);
    const visibility =
      connection.scope === ConnectorScope.USER
        ? FileVisibility.USER
        : FileVisibility.ORGANIZATION;
    const ownerUserId =
      connection.scope === ConnectorScope.USER ? connection.userId : null;
    const actorId = connection.connectedById || connection.userId;
    if (!actorId) {
      throw new Error('Connector has no acting user for ingest');
    }

    for (const remote of batch) {
      const existingItem = await this.prisma.withTenant(
        connection.organizationId,
        (tx) =>
          tx.connectorItem.findUnique({
            where: {
              connectionId_externalId: {
                connectionId: connection.id,
                externalId: remote.externalId,
              },
            },
          }),
      );

      if (
        existingItem &&
        existingItem.externalRevision &&
        remote.revision &&
        existingItem.externalRevision === remote.revision &&
        existingItem.storedFileId
      ) {
        await this.prisma.withTenant(connection.organizationId, (tx) =>
          tx.connectorItem.update({
            where: { id: existingItem.id },
            data: { lastSeenAt: new Date(), updatedAt: new Date() },
          }),
        );
        continue;
      }

      const fetched = await adapter.fetchFile(accessToken, remote);
      if (!fetched) {
        if (existingItem) {
          await this.prisma.withTenant(connection.organizationId, (tx) =>
            tx.connectorItem.update({
              where: { id: existingItem.id },
              data: { lastSeenAt: new Date(), updatedAt: new Date() },
            }),
          );
        }
        continue;
      }

      const created = await this.files.createUpload(
        connection.organizationId,
        actorId,
        {
          originalname: fetched.filename,
          mimetype: fetched.mimeType,
          size: fetched.buffer.length,
          buffer: fetched.buffer,
        },
        {
          visibility,
          ownerUserId,
          sourceConnectionId: connection.id,
          replaceFileId: existingItem?.storedFileId ?? undefined,
        },
      );

      await this.prisma.withTenant(connection.organizationId, (tx) =>
        tx.connectorItem.upsert({
          where: {
            connectionId_externalId: {
              connectionId: connection.id,
              externalId: remote.externalId,
            },
          },
          create: {
            connectionId: connection.id,
            organizationId: connection.organizationId,
            externalId: remote.externalId,
            externalRevision: remote.revision ?? null,
            name: (remote.pathName || remote.name).slice(0, 255),
            mimeType: remote.mimeType,
            storedFileId: created.id,
            lastSeenAt: new Date(),
          },
          update: {
            externalRevision: remote.revision ?? null,
            name: (remote.pathName || remote.name).slice(0, 255),
            mimeType: remote.mimeType,
            storedFileId: created.id,
            lastSeenAt: new Date(),
            updatedAt: new Date(),
          },
        }),
      );
    }
  }

  private async patchConnectionConfig(
    organizationId: string,
    connectionId: string,
    config: DriveConnectionConfig,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT set_config('app.file_worker', 'true', true)
      `;
      await tx.connectorConnection.update({
        where: { id: connectionId },
        data: { config, updatedAt: new Date() },
      });
    });
  }

  private async continueJob(
    job: ClaimedConnectorJob,
    organizationId: string,
    connectionId: string,
    config: DriveConnectionConfig,
    syncCursor: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT set_config('app.file_worker', 'true', true)
      `;
      await tx.connectorConnection.update({
        where: { id: connectionId },
        data: {
          config,
          syncCursor,
          lastError: null,
          status: ConnectorConnectionStatus.ACTIVE,
          updatedAt: new Date(),
        },
      });
      await tx.connectorSyncJob.update({
        where: { id: job.id },
        data: {
          status: ConnectorSyncJobStatus.PENDING,
          attempts: 0,
          runAfter: new Date(),
          lockedAt: null,
          lockedBy: null,
          updatedAt: new Date(),
        },
      });
    });
  }

  private async completeJob(
    job: ClaimedConnectorJob,
    organizationId: string,
    connectionId: string,
    config: DriveConnectionConfig,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT set_config('app.file_worker', 'true', true)
      `;
      await tx.connectorConnection.update({
        where: { id: connectionId },
        data: {
          config,
          syncCursor: '0',
          lastSyncedAt: new Date(),
          lastError: null,
          status: ConnectorConnectionStatus.ACTIVE,
          updatedAt: new Date(),
        },
      });
      await tx.connectorSyncJob.update({
        where: { id: job.id },
        data: {
          status: ConnectorSyncJobStatus.COMPLETED,
          completedAt: new Date(),
          lockedAt: null,
          lockedBy: null,
          updatedAt: new Date(),
        },
      });
    });
  }

  private async failJob(
    job: ClaimedConnectorJob,
    code: string,
    message: string,
    permanent: boolean,
  ) {
    const exhausted = permanent || job.attempts >= job.maxAttempts;
    const retryAt = new Date(
      Date.now() + Math.min(30 * 60_000, 2 ** Math.min(job.attempts, 8) * 1000),
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT set_config('app.file_worker', 'true', true)
      `;
      await tx.connectorSyncJob.update({
        where: { id: job.id },
        data: {
          status: exhausted
            ? ConnectorSyncJobStatus.FAILED
            : ConnectorSyncJobStatus.RETRY,
          runAfter: exhausted ? undefined : retryAt,
          lockedAt: null,
          lockedBy: null,
          lastErrorCode: code,
          lastErrorMessage: message.slice(0, 500),
          completedAt: exhausted ? new Date() : null,
          updatedAt: new Date(),
        },
      });
      if (exhausted) {
        await tx.connectorConnection.update({
          where: { id: job.connectionId },
          data: {
            lastError: message.slice(0, 500),
            updatedAt: new Date(),
          },
        });
      }
    });
  }
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
