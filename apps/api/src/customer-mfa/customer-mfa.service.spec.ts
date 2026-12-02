import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EncryptionService } from '../common/crypto/encryption.service';
import { RateLimitExceededException } from '../rate-limit/rate-limit.service';
import { hashRecoveryCode } from '../auth/auth.utils';
import { generateTotp } from '../platform/totp.util';
import { CustomerMfaService } from './customer-mfa.service';

type StoredMfa = {
  userId: string;
  totpSecretCiphertext: string;
  totpSecretIv: string;
  totpConfirmedAt: Date | null;
  lastAcceptedTotpStep: number | null;
};

type StoredCode = {
  userId: string;
  codeHash: string;
  usedAt: Date | null;
  invalidatedAt: Date | null;
};

describe('CustomerMfaService', () => {
  const encryption = new EncryptionService({
    getOrThrow: () => '11'.repeat(32),
  } as ConfigService);
  encryption.onModuleInit();

  const mfaRows = new Map<string, StoredMfa>();
  const codeRows: StoredCode[] = [];
  const prisma = {
    user: {
      findUnique: jest.fn(),
    },
    userMfa: {
      findUnique: jest.fn(({ where }: { where: { userId: string } }) => {
        return mfaRows.get(where.userId) ?? null;
      }),
      create: jest.fn(({ data }: { data: StoredMfa }) => {
        if (mfaRows.has(data.userId)) {
          const error = new Error('Unique constraint') as Error & {
            code: string;
          };
          error.code = 'P2002';
          throw error;
        }
        const row = {
          ...data,
          totpConfirmedAt: null,
          lastAcceptedTotpStep: null,
        };
        mfaRows.set(data.userId, row);
        return row;
      }),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: {
            userId: string;
            totpConfirmedAt?: null | { not: null };
            OR?: Array<
              | { lastAcceptedTotpStep: null }
              | { lastAcceptedTotpStep: { lt: number } }
            >;
          };
          data: {
            totpConfirmedAt?: Date;
            lastAcceptedTotpStep?: number;
          };
        }) => {
          const row = mfaRows.get(where.userId);
          if (!row) return { count: 0 };
          if (where.totpConfirmedAt === null && row.totpConfirmedAt !== null) {
            return { count: 0 };
          }
          if (
            where.totpConfirmedAt &&
            typeof where.totpConfirmedAt === 'object' &&
            row.totpConfirmedAt === null
          ) {
            return { count: 0 };
          }
          if (where.OR) {
            const step = data.lastAcceptedTotpStep ?? 0;
            const fresh =
              row.lastAcceptedTotpStep === null ||
              row.lastAcceptedTotpStep < step;
            if (!fresh) return { count: 0 };
          }
          mfaRows.set(where.userId, { ...row, ...data });
          return { count: 1 };
        },
      ),
    },
    mfaRecoveryCode: {
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: {
            userId: string;
            codeHash?: string;
            usedAt: null;
            invalidatedAt: null;
          };
          data: { usedAt?: Date; invalidatedAt?: Date };
        }) => {
          const matches = codeRows.filter(
            (row) =>
              row.userId === where.userId &&
              (where.codeHash === undefined ||
                row.codeHash === where.codeHash) &&
              row.usedAt === null &&
              row.invalidatedAt === null,
          );
          if (where.codeHash && matches.length !== 1) return { count: 0 };
          for (const row of matches) {
            if (data.usedAt) row.usedAt = data.usedAt;
            if (data.invalidatedAt) row.invalidatedAt = data.invalidatedAt;
          }
          return {
            count: where.codeHash
              ? matches.length === 1
                ? 1
                : 0
              : matches.length,
          };
        },
      ),
      createMany: jest.fn(
        ({ data }: { data: Array<{ userId: string; codeHash: string }> }) => {
          for (const row of data) {
            codeRows.push({
              userId: row.userId,
              codeHash: row.codeHash,
              usedAt: null,
              invalidatedAt: null,
            });
          }
          return { count: data.length };
        },
      ),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    (callback: (tx: typeof prisma) => unknown) => callback(prisma),
  );
  const rateLimits = {
    consume: jest.fn(),
    assertAvailable: jest.fn(),
    hit: jest.fn(),
    reset: jest.fn(),
  };
  const audit = { record: jest.fn() };
  const service = new CustomerMfaService(
    prisma as never,
    encryption,
    rateLimits as never,
    audit as never,
  );

  beforeEach(() => {
    mfaRows.clear();
    codeRows.splice(0, codeRows.length);
    jest.clearAllMocks();
    rateLimits.consume.mockReset();
    rateLimits.hit.mockReset();
    rateLimits.reset.mockReset();
    rateLimits.assertAvailable.mockReset();
    prisma.user.findUnique.mockImplementation(
      (args: { where: { id: string } }) => {
        if (args.where.id !== 'user-1') return null;
        return {
          id: 'user-1',
          email: 'member@example.com',
          activeOrganizationId: 'org-1',
          memberships: [{ organizationId: 'org-1' }],
        };
      },
    );
  });

  it('stores the TOTP secret encrypted and keeps the user relationship one-to-one', async () => {
    const enrollment = await service.beginEnrollment('user-1');
    const stored = mfaRows.get('user-1');

    expect(stored?.userId).toBe('user-1');
    expect(stored?.totpSecretCiphertext).toBeDefined();
    expect(stored?.totpSecretCiphertext).not.toContain(enrollment.secret);
    expect(stored?.totpSecretIv).toEqual(expect.any(String));
    expect(
      encryption.decrypt({
        ciphertext: stored!.totpSecretCiphertext,
        iv: stored!.totpSecretIv,
      }),
    ).toBe(enrollment.secret);
    expect(JSON.stringify(stored)).not.toContain(enrollment.secret);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'customer.mfa_enrollment_started',
        details: undefined,
      }),
    );
  });

  it('stores recovery-code hashes only, and a code works once', async () => {
    const enrollment = await service.beginEnrollment('user-1');
    const codes = await service.confirmEnrollment(
      'user-1',
      generateTotp(enrollment.secret),
    );

    expect(codes).toHaveLength(8);
    expect(codeRows).toHaveLength(8);
    for (const row of codeRows) {
      expect(row.codeHash).toHaveLength(64);
      expect(codes).not.toContain(row.codeHash);
      expect(row.codeHash).toBe(hashRecoveryCode(codes[codeRows.indexOf(row)]));
      expect(JSON.stringify(row)).not.toContain(codes[0]);
    }

    await expect(service.consumeRecoveryCode('user-1', codes[0])).resolves.toBe(
      true,
    );
    expect(codeRows[0]?.usedAt).toEqual(expect.any(Date));
    await expect(service.consumeRecoveryCode('user-1', codes[0])).resolves.toBe(
      false,
    );
  });

  it('invalidates the previous recovery-code set when a new set is generated', async () => {
    const enrollment = await service.beginEnrollment('user-1');
    const first = await service.confirmEnrollment(
      'user-1',
      generateTotp(enrollment.secret),
    );
    const second = await service.replaceRecoveryCodes('user-1');

    expect(second).not.toEqual(first);
    await expect(service.consumeRecoveryCode('user-1', first[1])).resolves.toBe(
      false,
    );
    await expect(
      service.consumeRecoveryCode('user-1', second[0]),
    ).resolves.toBe(true);
    expect(codeRows.filter((row) => row.invalidatedAt)).toHaveLength(8);
  });

  it('rejects a TOTP code that was already accepted', async () => {
    const enrollment = await service.beginEnrollment('user-1');
    const code = generateTotp(enrollment.secret);
    await service.confirmEnrollment('user-1', code);
    rateLimits.reset.mockClear();

    await expect(service.verifyTotp('user-1', code)).resolves.toBe(false);
    expect(rateLimits.consume).toHaveBeenCalled();
    expect(rateLimits.hit).not.toHaveBeenCalled();
    expect(rateLimits.reset).not.toHaveBeenCalled();
  });

  it('rejects concurrent attempts after five user failures without checking more codes', async () => {
    let failures = 0;
    rateLimits.consume.mockImplementation((rule: { name: string }) => {
      if (rule.name !== 'customer-mfa-fail:user') return Promise.resolve();
      failures += 1;
      if (failures > 5)
        return Promise.reject(new RateLimitExceededException(60));
      return Promise.resolve();
    });

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        service.verifyTotp('user-1', '000000', '10.0.0.1'),
      ),
    );

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(5);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(3);
    expect(prisma.userMfa.findUnique).toHaveBeenCalledTimes(5);
    expect(rateLimits.assertAvailable).not.toHaveBeenCalled();
  });

  it('does not check a code when the rate-limit store is unavailable', async () => {
    rateLimits.consume.mockRejectedValue(new ServiceUnavailableException());

    await expect(
      service.verifyTotp('user-1', '000000', '10.0.0.1'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(prisma.userMfa.findUnique).not.toHaveBeenCalled();
  });
});
