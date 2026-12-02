import { Injectable, Logger } from '@nestjs/common';
import { AuditOutboxStatus, Prisma } from '@contexual/database';
import { PrismaService } from '../database/prisma.service';

type OutboxRow = {
  id: string;
  idempotencyKey: string;
  organizationId: string;
  actorId: string | null;
  action: string;
  details: Prisma.JsonValue;
  attempts: number;
  maxAttempts: number;
  status: AuditOutboxStatus;
};

const SECRET_KEY = /secret|token|code|password|nonce|proof/i;

@Injectable()
export class AuditOutboxService {
  private readonly logger = new Logger(AuditOutboxService.name);
  private readonly workerId = `audit-${process.pid}-${crypto.randomUUID()}`;
  private stopping = false;

  constructor(private readonly prisma: PrismaService) {}

  stop() {
    this.stopping = true;
  }

  async run(): Promise<void> {
    this.logger.log(`Audit outbox processor ${this.workerId} started`);
    while (!this.stopping) {
      const processed = await this.processNext().catch((error: unknown) => {
        this.logger.error(
          'Unexpected audit outbox loop failure',
          error instanceof Error ? error.stack : String(error),
        );
        return false;
      });
      if (!processed) await delay(1_000);
    }
  }

  async noteNotification(ids: string[], notified: boolean): Promise<void> {
    for (const id of ids) {
      const row = await this.prisma.auditOutbox.findUnique({ where: { id } });
      if (!row || row.status === AuditOutboxStatus.DELIVERED) continue;
      const details = detailsRecord(row.details);
      details.notified = notified;
      await this.prisma.auditOutbox.updateMany({
        where: {
          id,
          status: { in: [AuditOutboxStatus.PENDING, AuditOutboxStatus.RETRY] },
        },
        data: { details },
      });
    }
  }

  /**
   * Writes the audit rows for these intents. A failure leaves the row pending
   * so a later pass can retry. This does not report success for a row that
   * was not written.
   */
  async deliverByIds(ids: string[]): Promise<number> {
    let delivered = 0;
    for (const id of ids) {
      const wrote = await this.deliverId(id).catch((error: unknown) => {
        this.logger.error(
          `Audit delivery failed for outbox ${id}`,
          error instanceof Error ? error.stack : undefined,
        );
        return false;
      });
      if (wrote) delivered += 1;
    }
    return delivered;
  }

  async processNext(): Promise<boolean> {
    const claimed = await this.claimNext();
    if (!claimed) return false;
    await this.deliverId(claimed.id);
    return true;
  }

  private async deliverId(id: string): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<OutboxRow[]>`
          SELECT "id", "idempotencyKey", "organizationId", "actorId", "action",
                 "details", "attempts", "maxAttempts", "status"
          FROM "AuditOutbox"
          WHERE "id" = ${id}
          FOR UPDATE
        `;
        const row = locked[0];
        if (!row || row.status === AuditOutboxStatus.DELIVERED) return false;
        await this.writeAuditOnce(tx, row);
        await tx.auditOutbox.update({
          where: { id: row.id },
          data: {
            status: AuditOutboxStatus.DELIVERED,
            deliveredAt: new Date(),
            lockedAt: null,
            lockedBy: null,
            lastError: null,
          },
        });
        return true;
      });
    } catch (error) {
      const message = safeError(error);
      const row = await this.prisma.auditOutbox.findUnique({
        where: { id },
        select: { attempts: true, maxAttempts: true },
      });
      const attempts = row?.attempts ?? 1;
      const retryable = !row || attempts < row.maxAttempts;
      await this.prisma.auditOutbox.updateMany({
        where: { id, status: { not: AuditOutboxStatus.DELIVERED } },
        data: {
          status: retryable
            ? AuditOutboxStatus.RETRY
            : AuditOutboxStatus.FAILED,
          runAfter: new Date(Date.now() + retryDelayMs(attempts)),
          lockedAt: null,
          lockedBy: null,
          lastError: message,
        },
      });
      return false;
    }
  }

  private async writeAuditOnce(
    tx: Prisma.TransactionClient,
    row: OutboxRow,
  ): Promise<void> {
    const details = detailsRecord(row.details);
    if (Object.keys(details).some((key) => SECRET_KEY.test(key))) {
      throw new Error('Audit details contain a disallowed field');
    }
    const existing = await tx.auditLog.findFirst({
      where: {
        organizationId: row.organizationId,
        action: row.action,
        details: {
          path: ['idempotencyKey'],
          equals: row.idempotencyKey,
        },
      },
      select: { id: true },
    });
    if (existing) return;
    await tx.auditLog.create({
      data: {
        organizationId: row.organizationId,
        actorId: row.actorId,
        action: row.action,
        details,
      },
    });
  }

  private async claimNext(): Promise<{ id: string } | null> {
    const staleBefore = new Date(Date.now() - 5 * 60_000);
    const rows = await this.prisma.$transaction(async (tx) => {
      await tx.auditOutbox.updateMany({
        where: {
          status: AuditOutboxStatus.PROCESSING,
          lockedAt: { lt: staleBefore },
        },
        data: {
          status: AuditOutboxStatus.RETRY,
          runAfter: new Date(),
          lockedAt: null,
          lockedBy: null,
          lastError: 'A stale audit worker lock was recovered',
        },
      });
      return tx.$queryRaw<{ id: string }[]>`
        WITH candidate AS (
          SELECT "id"
          FROM "AuditOutbox"
          WHERE "status" IN ('PENDING', 'RETRY')
            AND "runAfter" <= CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
          ORDER BY "runAfter" ASC, "createdAt" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        UPDATE "AuditOutbox" AS item
        SET "status" = 'PROCESSING',
            "attempts" = item."attempts" + 1,
            "lockedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC',
            "lockedBy" = ${this.workerId},
            "updatedAt" = CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
        FROM candidate
        WHERE item."id" = candidate."id"
        RETURNING item."id"
      `;
    });
    return rows[0] ?? null;
  }
}

function detailsRecord(
  value: Prisma.JsonValue,
): Record<string, Prisma.JsonValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const details: Record<string, Prisma.JsonValue> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) details[key] = entry;
  }
  return details;
}

function safeError(error: unknown): string {
  const message =
    error instanceof Error ? error.message : 'Audit delivery failed';
  return message.slice(0, 300);
}

function retryDelayMs(attempt: number): number {
  return Math.min(60 * 60_000, 1_000 * 2 ** Math.max(0, attempt - 1));
}

function delay(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
