import { ConfigService } from '@nestjs/config';
import { EncryptionService } from '../common/crypto/encryption.service';
import { CustomerMfaService } from '../customer-mfa/customer-mfa.service';
import { hashRecoveryCode } from './auth.utils';
import type { AuthUser } from './auth.types';
import { CustomerMfaChallengeService } from './customer-mfa-challenge.service';
import { generateTotp, generateTotpSecret } from '../platform/totp.util';
import { SessionsService } from '../sessions/sessions.service';

type CodeRow = { hash: string; used: boolean; invalidated: boolean };

const user: AuthUser = {
  id: 'user-1',
  email: 'member@example.com',
  name: 'Member',
  emailVerifiedAt: new Date(),
  sessionVersion: 1,
  activeOrganizationId: 'org-1',
  memberships: [],
  sessionId: 'pending-1',
};

describe('customer MFA verification atomicity', () => {
  const encryption = new EncryptionService({
    getOrThrow: () => '22'.repeat(32),
  } as ConfigService);
  encryption.onModuleInit();

  const state = {
    pendingRevoked: false,
    confirmedAt: null as Date | null,
    step: null as number | null,
    ciphertext: '',
    iv: '',
    rows: [] as CodeRow[],
    sessions: [] as string[],
    reveals: [] as Array<{ userId: string; sessionId: string }>,
    failCreate: false,
  };

  function snapshot() {
    return {
      pendingRevoked: state.pendingRevoked,
      confirmedAt: state.confirmedAt,
      step: state.step,
      rows: state.rows.map((row) => ({ ...row })),
      sessions: [...state.sessions],
      reveals: state.reveals.map((row) => ({ ...row })),
    };
  }

  function restore(saved: ReturnType<typeof snapshot>) {
    state.pendingRevoked = saved.pendingRevoked;
    state.confirmedAt = saved.confirmedAt;
    state.step = saved.step;
    state.rows = saved.rows;
    state.sessions = saved.sessions;
    state.reveals = saved.reveals;
  }

  const prisma = {
    user: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          id: 'user-1',
          email: user.email,
          activeOrganizationId: 'org-1',
          memberships: [{ organizationId: 'org-1' }],
        }),
      ),
    },
    userMfa: {
      findUnique: jest.fn(() =>
        Promise.resolve(
          state.ciphertext
            ? {
                userId: 'user-1',
                totpSecretCiphertext: state.ciphertext,
                totpSecretIv: state.iv,
                totpConfirmedAt: state.confirmedAt,
                lastAcceptedTotpStep: state.step,
              }
            : null,
        ),
      ),
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: { totpConfirmedAt?: null | { not: null } };
          data: { totpConfirmedAt?: Date; lastAcceptedTotpStep?: number };
        }) => {
          if (where.totpConfirmedAt === null) {
            if (state.confirmedAt) return { count: 0 };
            state.confirmedAt = data.totpConfirmedAt ?? new Date();
            state.step = data.lastAcceptedTotpStep ?? null;
            return { count: 1 };
          }
          if (!state.confirmedAt || data.lastAcceptedTotpStep === undefined) {
            return { count: 0 };
          }
          if (state.step !== null && data.lastAcceptedTotpStep <= state.step) {
            return { count: 0 };
          }
          state.step = data.lastAcceptedTotpStep;
          return { count: 1 };
        },
      ),
      deleteMany: jest.fn(),
    },
    mfaRecoveryCode: {
      updateMany: jest.fn(
        ({
          where,
        }: {
          where: { codeHash?: string; usedAt: null; invalidatedAt: null };
        }) => {
          const matches = state.rows.filter(
            (row) =>
              !row.used &&
              !row.invalidated &&
              (where.codeHash === undefined || row.hash === where.codeHash),
          );
          if (where.codeHash && matches.length !== 1) return { count: 0 };
          for (const row of matches) {
            if (where.codeHash) row.used = true;
            else row.invalidated = true;
          }
          return { count: where.codeHash ? 1 : matches.length };
        },
      ),
      createMany: jest.fn(
        ({ data }: { data: Array<{ userId: string; codeHash: string }> }) => {
          for (const row of data) {
            state.rows.push({
              hash: row.codeHash,
              used: false,
              invalidated: false,
            });
          }
          return { count: data.length };
        },
      ),
    },
    mfaRecoveryReveal: {
      create: jest.fn(
        ({ data }: { data: { userId: string; sessionId: string } }) => {
          state.reveals.push({
            userId: data.userId,
            sessionId: data.sessionId,
          });
          return { id: `reveal-${state.reveals.length}` };
        },
      ),
    },
    refreshToken: {
      updateMany: jest.fn(({ where }: { where: { id?: string } }) => {
        if (where.id !== 'pending-1' || state.pendingRevoked)
          return { count: 0 };
        state.pendingRevoked = true;
        return { count: 1 };
      }),
      create: jest.fn(() => {
        if (state.failCreate) {
          state.failCreate = false;
          throw new Error('session insert failed');
        }
        const id = `verified-${state.sessions.length + 1}`;
        state.sessions.push(id);
        return { id };
      }),
    },
    $transaction: jest.fn(),
  };

  let queue = Promise.resolve();
  prisma.$transaction.mockImplementation(
    (callback: (tx: typeof prisma) => Promise<unknown>) => {
      const run = queue.then(async () => {
        const saved = snapshot();
        try {
          return await callback(prisma);
        } catch (error) {
          restore(saved);
          throw error;
        }
      });
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
  );

  const cookies = {
    getRefreshTokenExpiry: jest.fn(() => new Date('2030-01-01T00:00:00.000Z')),
    pendingExpiresAt: jest.fn(() => new Date('2030-01-01T00:10:00.000Z')),
    signAccessToken: jest.fn(() => 'access-token'),
    signPendingToken: jest.fn(() => 'pending-token'),
    setAuthCookies: jest.fn(),
    setAccessCookie: jest.fn(),
    setPendingCookie: jest.fn(),
    clearAuthCookies: jest.fn(),
    getPostAuthRedirect: jest.fn(() => '/dashboard'),
    readToken: jest.fn(() => ({
      sub: 'user-1',
      purpose: 'mfa_pending',
      sessionId: 'pending-1',
      email: user.email,
      emailVerified: true,
      hasMembership: false,
      sessionVersion: 1,
    })),
  };
  const customerMfa = new CustomerMfaService(
    prisma as never,
    encryption,
    {
      consume: jest.fn(),
      reset: jest.fn(),
      hit: jest.fn(),
      assertAvailable: jest.fn(),
    } as never,
    { record: jest.fn() } as never,
  );
  const sessions = new SessionsService(
    prisma as never,
    cookies as never,
    {
      evaluate: jest.fn(),
    } as never,
  );
  const challenge = new CustomerMfaChallengeService(
    customerMfa,
    sessions,
    cookies as never,
  );
  const response = {} as never;

  function plantSecret(confirmed: boolean) {
    const secret = generateTotpSecret();
    const encrypted = encryption.encrypt(secret);
    state.ciphertext = encrypted.ciphertext;
    state.iv = encrypted.iv;
    state.confirmedAt = confirmed ? new Date() : null;
    state.step = null;
    return secret;
  }

  function plantCodes(codes: string[]) {
    state.rows = codes.map((code) => ({
      hash: hashRecoveryCode(code),
      used: false,
      invalidated: false,
    }));
  }

  beforeEach(() => {
    state.pendingRevoked = false;
    state.confirmedAt = null;
    state.step = null;
    state.ciphertext = '';
    state.iv = '';
    state.rows = [];
    state.sessions = [];
    state.reveals = [];
    state.failCreate = false;
    queue = Promise.resolve();
    jest.clearAllMocks();
  });

  it('lets only one of two different recovery codes claim the pending session', async () => {
    plantCodes(['AAAA-BBBB-CCCC', 'DDDD-EEEE-FFFF']);

    const results = await Promise.allSettled([
      challenge.verifyRecovery(user, 'AAAA-BBBB-CCCC', '127.0.0.1', response),
      challenge.verifyRecovery(user, 'DDDD-EEEE-FFFF', '127.0.0.1', response),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === 'rejected'),
    ).toHaveLength(1);
    expect(state.rows.filter((row) => row.used)).toHaveLength(1);
    expect(state.sessions).toHaveLength(1);
    expect(cookies.setAuthCookies).toHaveBeenCalledTimes(1);
  });

  it('accepts one concurrent use of the same recovery code', async () => {
    plantCodes(['AAAA-BBBB-CCCC']);

    const results = await Promise.allSettled([
      challenge.verifyRecovery(user, 'AAAA-BBBB-CCCC', '127.0.0.1', response),
      challenge.verifyRecovery(user, 'AAAA-BBBB-CCCC', '127.0.0.1', response),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(state.rows.filter((row) => row.used)).toHaveLength(1);
    expect(state.sessions).toHaveLength(1);
  });

  it('does not keep a TOTP step when session issuance fails', async () => {
    const secret = plantSecret(true);
    const code = generateTotp(secret);
    state.failCreate = true;

    await expect(
      challenge.verify(user, code, '127.0.0.1', response),
    ).rejects.toThrow('session insert failed');
    expect(state.step).toBeNull();
    expect(state.pendingRevoked).toBe(false);
    expect(state.sessions).toHaveLength(0);
    expect(cookies.setAuthCookies).not.toHaveBeenCalled();

    await expect(
      challenge.verify(user, code, '127.0.0.1', response),
    ).resolves.toEqual({
      redirectTo: '/dashboard',
      user: { id: user.id, email: user.email, name: user.name },
    });
    expect(typeof state.step).toBe('number');
    expect(state.sessions).toHaveLength(1);
  });

  it('does not persist enrollment or hide recovery codes when session issuance fails', async () => {
    const secret = plantSecret(false);
    const code = generateTotp(secret);
    state.failCreate = true;

    await expect(
      challenge.confirm(user, code, '127.0.0.1', response),
    ).rejects.toThrow('session insert failed');
    expect(state.confirmedAt).toBeNull();
    expect(state.rows).toHaveLength(0);
    expect(state.reveals).toHaveLength(0);
    expect(state.pendingRevoked).toBe(false);

    const confirmed = await challenge.confirm(
      user,
      code,
      '127.0.0.1',
      response,
    );
    expect(confirmed.recoveryCodes).toHaveLength(8);
    expect(state.confirmedAt).toBeInstanceOf(Date);
    expect(state.rows).toHaveLength(8);
    expect(state.sessions).toHaveLength(1);
    expect(state.reveals).toEqual([
      { userId: user.id, sessionId: state.sessions[0] },
    ]);
    for (const recoveryCode of confirmed.recoveryCodes) {
      expect(
        state.rows.some((row) => row.hash === hashRecoveryCode(recoveryCode)),
      ).toBe(true);
    }
  });

  it('revokes a pending credential on logout so a copy cannot be verified', async () => {
    plantCodes(['AAAA-BBBB-CCCC']);

    await sessions.logout(undefined, response, 'pending-jwt');
    expect(state.pendingRevoked).toBe(true);

    await expect(
      challenge.verifyRecovery(user, 'AAAA-BBBB-CCCC', '127.0.0.1', response),
    ).rejects.toThrow('MFA verification is required');
    expect(state.rows.every((row) => !row.used)).toBe(true);
    expect(state.sessions).toHaveLength(0);
  });

  it('rejects reuse of a pending credential after verification succeeds', async () => {
    plantCodes(['AAAA-BBBB-CCCC', 'DDDD-EEEE-FFFF']);

    await challenge.verifyRecovery(
      user,
      'AAAA-BBBB-CCCC',
      '127.0.0.1',
      response,
    );
    await expect(
      challenge.verifyRecovery(user, 'DDDD-EEEE-FFFF', '127.0.0.1', response),
    ).rejects.toThrow('MFA verification is required');

    expect(state.rows.filter((row) => row.used)).toHaveLength(1);
    expect(
      state.rows.find((row) => row.hash === hashRecoveryCode('DDDD-EEEE-FFFF'))
        ?.used,
    ).toBe(false);
    expect(state.sessions).toHaveLength(1);
  });
});
