import { ConfigService } from '@nestjs/config';
import { EncryptionService } from '../common/crypto/encryption.service';
import { CustomerMfaService } from './customer-mfa.service';

type Reveal = {
  id: string;
  userId: string;
  sessionId: string;
  ciphertext: string;
  iv: string;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
};

describe('recovery-code retrieval', () => {
  const encryption = new EncryptionService({
    getOrThrow: () => '11'.repeat(32),
  } as ConfigService);
  encryption.onModuleInit();

  function serviceWith(initial: Reveal | null) {
    let row = initial;
    const table = {
      deleteMany: jest.fn(
        ({ where }: { where: { expiresAt?: { lt: Date } } }) => {
          if (row && where.expiresAt && row.expiresAt < where.expiresAt.lt) {
            row = null;
          }
          return Promise.resolve({ count: row ? 0 : 1 });
        },
      ),
      findFirst: jest.fn(
        ({
          where,
        }: {
          where: {
            userId: string;
            sessionId: string;
            consumedAt: null;
            expiresAt: { gt: Date };
          };
        }) => {
          if (
            !row ||
            row.userId !== where.userId ||
            row.sessionId !== where.sessionId ||
            row.consumedAt !== null ||
            row.expiresAt <= where.expiresAt.gt
          ) {
            return null;
          }
          return Promise.resolve(row);
        },
      ),
      updateMany: jest.fn(
        ({ where }: { where: { id: string; consumedAt: null } }) => {
          if (!row || row.id !== where.id || row.consumedAt !== null) {
            return Promise.resolve({ count: 0 });
          }
          row = { ...row, consumedAt: new Date() };
          return Promise.resolve({ count: 1 });
        },
      ),
      delete: jest.fn(() => {
        row = null;
        return Promise.resolve({ id: 'gone' });
      }),
      create: jest.fn(),
    };
    const prisma = {
      mfaRecoveryReveal: table,
      $transaction: async (
        callback: (tx: { mfaRecoveryReveal: typeof table }) => Promise<unknown>,
      ) => callback({ mfaRecoveryReveal: table }),
    };
    const service = new CustomerMfaService(
      prisma as never,
      encryption,
      {} as never,
      {} as never,
    );
    return { service, table };
  }

  function reveal(overrides: Partial<Reveal> = {}): Reveal {
    const encrypted = encryption.encrypt(JSON.stringify(['code-1', 'code-2']));
    return {
      id: 'reveal-1',
      userId: 'user-1',
      sessionId: 'session-1',
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      consumedAt: null,
      createdAt: new Date(),
      ...overrides,
    };
  }

  it('returns the codes once to the same user and session', async () => {
    const { service } = serviceWith(reveal());
    await expect(
      service.takeRecoveryReveal('user-2', 'session-1'),
    ).resolves.toBeNull();
    await expect(
      service.takeRecoveryReveal('user-1', 'session-2'),
    ).resolves.toBeNull();
    await expect(
      service.takeRecoveryReveal('user-1', 'session-1'),
    ).resolves.toEqual(['code-1', 'code-2']);
    await expect(
      service.takeRecoveryReveal('user-1', 'session-1'),
    ).resolves.toBeNull();
  });

  it('lets only one of two concurrent retrievals succeed', async () => {
    const { service } = serviceWith(reveal());
    const results = await Promise.all([
      service.takeRecoveryReveal('user-1', 'session-1'),
      service.takeRecoveryReveal('user-1', 'session-1'),
    ]);
    expect(results.filter((codes) => codes !== null)).toHaveLength(1);
    expect(results.find((codes) => codes !== null)).toEqual([
      'code-1',
      'code-2',
    ]);
  });

  it('deletes an expired retrieval record without returning codes', async () => {
    const { service, table } = serviceWith(
      reveal({ expiresAt: new Date(Date.now() - 1000) }),
    );
    await expect(
      service.takeRecoveryReveal('user-1', 'session-1'),
    ).resolves.toBeNull();
    expect(table.deleteMany).toHaveBeenCalled();
    expect(table.updateMany).not.toHaveBeenCalled();
  });
});
