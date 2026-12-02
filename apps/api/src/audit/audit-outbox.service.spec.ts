import { AuditOutboxStatus } from '@contexual/database';
import { AuditOutboxService } from './audit-outbox.service';

describe('AuditOutboxService', () => {
  function harness() {
    const audits: Array<Record<string, unknown>> = [];
    let failWrites = 0;
    const row = {
      id: 'out-1',
      idempotencyKey: 'customer.mfa_reset_by_admin:reset:org-1',
      organizationId: 'org-1',
      actorId: 'admin-1',
      action: 'customer.mfa_reset_by_admin',
      details: {
        idempotencyKey: 'customer.mfa_reset_by_admin:reset:org-1',
        targetUserId: 'user-1',
        organizationId: 'org-1',
        reset: true,
        notified: false,
      } as Record<string, unknown>,
      attempts: 0,
      maxAttempts: 8,
      status: AuditOutboxStatus.PENDING,
    };
    const prisma = {
      auditOutbox: {
        findUnique: jest.fn(() => Promise.resolve(row)),
        updateMany: jest.fn(
          ({
            data,
          }: {
            data: {
              status?: AuditOutboxStatus;
              details?: Record<string, unknown>;
            };
          }) => {
            if (data.status) row.status = data.status;
            if (data.details) row.details = data.details;
            return Promise.resolve({ count: 1 });
          },
        ),
        update: jest.fn(
          ({ data }: { data: { status?: AuditOutboxStatus } }) => {
            if (data.status) row.status = data.status;
            return Promise.resolve(row);
          },
        ),
      },
      auditLog: {
        findFirst: jest.fn(() =>
          Promise.resolve(audits.length > 0 ? { id: 'log-1' } : null),
        ),
        create: jest.fn(
          ({ data }: { data: { details: Record<string, unknown> } }) => {
            if (failWrites > 0) {
              failWrites -= 1;
              return Promise.reject(new Error('temporary audit failure'));
            }
            audits.push(data.details);
            return Promise.resolve({ id: 'log-1' });
          },
        ),
      },
      $queryRaw: jest.fn(() => Promise.resolve([row])),
      $transaction: jest.fn(
        (callback: (tx: typeof prisma) => Promise<unknown>) => callback(prisma),
      ),
    };
    return {
      service: new AuditOutboxService(prisma as never),
      audits,
      row,
      failOnce: () => {
        failWrites = 1;
      },
    };
  }

  it('retries a failed audit write and does not duplicate a delivered event', async () => {
    const { service, audits, row, failOnce } = harness();
    await service.noteNotification(['out-1'], true);
    expect(row.details.notified).toBe(true);
    expect(row.status).toBe(AuditOutboxStatus.PENDING);

    failOnce();
    await expect(service.deliverByIds(['out-1'])).resolves.toBe(0);
    expect(row.status).toBe(AuditOutboxStatus.RETRY);
    expect(audits).toHaveLength(0);

    await expect(service.deliverByIds(['out-1'])).resolves.toBe(1);
    expect(row.status).toBe(AuditOutboxStatus.DELIVERED);
    expect(audits).toEqual([
      expect.objectContaining({
        targetUserId: 'user-1',
        organizationId: 'org-1',
        reset: true,
        notified: true,
      }),
    ]);
    expect(JSON.stringify(audits)).not.toMatch(/recovery|totp|proof|password/i);

    await expect(service.deliverByIds(['out-1'])).resolves.toBe(0);
    expect(audits).toHaveLength(1);
  });
});
