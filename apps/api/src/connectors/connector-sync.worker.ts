import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectorConnectionStatus,
  ConnectorSyncJobStatus,
  FileVisibility,
  ConnectorScope,
} from '@contexual/database';
import { PrismaService } from '../database/prisma.service';
import { FilesService } from '../files/files.service';
import { parseDriveConfig } from './connector.adapter';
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

@Injectable()
export class ConnectorSyncWorkerService {
  private readonly logger = new Logger(ConnectorSyncWorkerService.name);
  private readonly workerId = `${process.pid}-connector-${crypto.randomUUID()}`;
  private readonly staleLockMs: number;
  private readonly pollIntervalMs: number;
  private stopping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly connectors: ConnectorsService,
    private readonly registry: ConnectorRegistry,
    private readonly files: FilesService,
    config: ConfigService,
  ) {
    this.staleLockMs = Number(
      config.get<string>('FILE_JOB_STALE_LOCK_MS') || 10 * 60_000,
    );
    this.pollIntervalMs = Number(
      config.get<string>('CONNECTOR_SYNC_POLL_MS') ||
        config.get<string>('FILE_WORKER_POLL_MS') ||
        2_000,
    );
  }

  stop() {
    this.stopping = true;
  }

  async run(): Promise<void> {
    this.logger.log(`Connector sync worker ${this.workerId} started`);
    while (!this.stopping) {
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
      const folderIds = parseDriveConfig(connection.config).folders.map(
        (folder) => folder.id,
      );
      if (folderIds.length === 0) {
        await this.completeJob(job, connection.organizationId, connection.id);
        return;
      }

      const remoteFiles = await adapter.listFilesInFolders(
        accessToken,
        folderIds,
      );
      const cursorOffset = Number(connection.syncCursor || '0');
      const batch = remoteFiles.slice(
        cursorOffset,
        cursorOffset + SYNC_BATCH_SIZE,
      );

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
        if (!fetched) continue;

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
              name: remote.name.slice(0, 255),
              mimeType: remote.mimeType,
              storedFileId: created.id,
              lastSeenAt: new Date(),
            },
            update: {
              externalRevision: remote.revision ?? null,
              name: remote.name.slice(0, 255),
              mimeType: remote.mimeType,
              storedFileId: created.id,
              lastSeenAt: new Date(),
              updatedAt: new Date(),
            },
          }),
        );
      }

      const nextOffset = cursorOffset + batch.length;
      const done = nextOffset >= remoteFiles.length;
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          SELECT set_config('app.file_worker', 'true', true)
        `;
        await tx.connectorConnection.update({
          where: { id: connection.id },
          data: {
            syncCursor: done ? '0' : String(nextOffset),
            lastSyncedAt: done ? new Date() : connection.lastSyncedAt,
            lastError: null,
            status: ConnectorConnectionStatus.ACTIVE,
            updatedAt: new Date(),
          },
        });
        if (done) {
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
        } else {
          // Continuation batches are not failures — reset attempts so large
          // folder syncs are not exhausted by maxAttempts.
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
        }
      });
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

  private async completeJob(
    job: ClaimedConnectorJob,
    organizationId: string,
    connectionId: string,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT set_config('app.file_worker', 'true', true)
      `;
      await tx.connectorConnection.update({
        where: { id: connectionId },
        data: {
          syncCursor: '0',
          lastSyncedAt: new Date(),
          lastError: null,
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
