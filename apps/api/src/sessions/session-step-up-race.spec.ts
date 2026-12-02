import { UnauthorizedException } from '@nestjs/common';
import { SessionAssurance } from '@contexual/database';
import { hashRefreshToken } from '../auth/auth.utils';
import { SessionsService } from './sessions.service';

type Row = {
  id: string;
  userId: string;
  tokenHash: string;
  assurance: SessionAssurance;
  revokedAt: Date | null;
  replacedBySessionId: string | null;
  expiresAt: Date;
};

describe('step-up and refresh races', () => {
  const user = {
    id: 'user-1',
    email: 'member@example.com',
    name: 'Member',
    emailVerifiedAt: new Date(),
    sessionVersion: 1,
    activeOrganizationId: 'org-1',
    memberships: [],
  };
  const rows: Row[] = [];
  let sequence = 0;
  let queue: Promise<unknown> = Promise.resolve();

  function enqueue(work: () => Promise<unknown>): Promise<unknown> {
    const run = queue.then(work);
    queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
  let pauseRefresh = false;
  let releaseRefresh: () => void = () => undefined;
  let waitForRefreshRead: Promise<void> = Promise.resolve();

  function matches(
    row: Row,
    where: {
      id?: string;
      tokenHash?: string;
      userId?: string;
      assurance?: SessionAssurance;
      revokedAt?: null;
      replacedBySessionId?: null;
      expiresAt?: { gt: Date };
    },
  ) {
    if (where.id !== undefined && row.id !== where.id) return false;
    if (where.tokenHash !== undefined && row.tokenHash !== where.tokenHash) {
      return false;
    }
    if (where.userId !== undefined && row.userId !== where.userId) return false;
    if (where.assurance !== undefined && row.assurance !== where.assurance) {
      return false;
    }
    if (where.revokedAt === null && row.revokedAt !== null) return false;
    if (
      where.replacedBySessionId === null &&
      row.replacedBySessionId !== null
    ) {
      return false;
    }
    if (where.expiresAt?.gt && row.expiresAt <= where.expiresAt.gt)
      return false;
    return true;
  }

  type RaceDb = {
    refreshToken: {
      findUnique: jest.Mock;
      updateMany: jest.Mock;
      update: jest.Mock;
      create: jest.Mock;
    };
    $transaction: (
      callback: (tx: object) => Promise<unknown>,
    ) => Promise<unknown>;
  };

  const prisma: RaceDb = {
    refreshToken: {
      findUnique: jest.fn(
        async (args: { where: { id?: string; tokenHash?: string } }) => {
          const row = rows.find((item) => matches(item, args.where));
          const snapshot = row ? { ...row, user } : null;
          if (pauseRefresh && args.where.tokenHash) {
            pauseRefresh = false;
            releaseRefresh();
            await waitForRefreshRead;
          }
          return snapshot;
        },
      ),
      updateMany: jest.fn(
        (args: {
          where: {
            id?: string;
            tokenHash?: string;
            userId?: string;
            revokedAt?: null;
            replacedBySessionId?: null;
            assurance?: SessionAssurance;
          };
          data: { revokedAt?: Date; replacedBySessionId?: string };
        }) => {
          const matched = rows.filter((row) => matches(row, args.where));
          for (const row of matched) Object.assign(row, args.data);
          return { count: matched.length };
        },
      ),
      update: jest.fn(),
      create: jest.fn(
        (args: {
          data: Omit<Row, 'id' | 'revokedAt' | 'replacedBySessionId'> & {
            revokedAt?: Date | null;
            replacedBySessionId?: string | null;
          };
        }) => {
          sequence += 1;
          const row: Row = {
            id: `row-${sequence}`,
            revokedAt: null,
            replacedBySessionId: null,
            ...args.data,
          };
          rows.push(row);
          return row;
        },
      ),
    },
    $transaction: (callback) => enqueue(() => callback(prisma)),
  };
  const cookies = {
    getRefreshTokenExpiry: jest.fn(() => new Date('2030-01-01T00:00:00.000Z')),
    pendingExpiresAt: jest.fn(() => new Date('2030-01-01T00:10:00.000Z')),
    signAccessToken: jest.fn(() => 'access-token'),
    signPendingToken: jest.fn(() => 'pending-token'),
    setAuthCookies: jest.fn(),
    setAccessCookie: jest.fn(),
    setPendingCookie: jest.fn(),
    clearAuthCookies: jest.fn(),
    readToken: jest.fn(),
  };
  const policy = { evaluate: jest.fn() };
  const service = new SessionsService(
    prisma as never,
    cookies as never,
    policy as never,
  );
  const response = {} as never;

  function seedPassword(id: string, secret: string) {
    rows.push({
      id,
      userId: user.id,
      tokenHash: hashRefreshToken(secret),
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      replacedBySessionId: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });
  }

  beforeEach(() => {
    rows.length = 0;
    sequence = 0;
    queue = Promise.resolve();
    pauseRefresh = false;
    jest.clearAllMocks();
    policy.evaluate.mockResolvedValue({
      requiresMfa: true,
      totpConfirmed: true,
    });
  });

  it('keeps the new pending challenge when the old refresh cookie arrives afterward', async () => {
    seedPassword('session-1', 'old-secret');
    seedPassword('session-2', 'other-secret');
    rows[1].assurance = SessionAssurance.MFA_VERIFIED;

    await service.beginMfaChallenge(
      { ...user, sessionId: 'session-1' },
      'old-secret',
      response,
    );
    cookies.clearAuthCookies.mockClear();
    cookies.setAccessCookie.mockClear();

    await expect(service.refresh('old-secret', response)).rejects.toThrow(
      'MFA verification is required',
    );

    const pending = rows.find(
      (row) => row.assurance === SessionAssurance.MFA_PENDING,
    );
    expect(pending?.revokedAt).toBeNull();
    expect(pending?.userId).toBe(user.id);
    expect(rows[1].revokedAt).toBeNull();
    expect(cookies.setAccessCookie).not.toHaveBeenCalled();
    expect(cookies.clearAuthCookies).not.toHaveBeenCalled();
  });

  it('does not revoke the pending challenge when refresh read a token step-up then replaced', async () => {
    seedPassword('session-1', 'old-secret');
    seedPassword('session-2', 'other-secret');
    pauseRefresh = true;
    let resumeStepUp: () => void = () => undefined;
    waitForRefreshRead = new Promise<void>((resolve) => {
      resumeStepUp = resolve;
    });
    const seen = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });

    const refreshResult = service.refresh('old-secret', response);
    await seen;
    await service.beginMfaChallenge(
      { ...user, sessionId: 'session-1' },
      'old-secret',
      response,
    );
    cookies.clearAuthCookies.mockClear();
    cookies.setAccessCookie.mockClear();
    resumeStepUp();

    await expect(refreshResult).rejects.toThrow('MFA verification is required');
    const pending = rows.filter(
      (row) => row.assurance === SessionAssurance.MFA_PENDING && !row.revokedAt,
    );
    expect(pending).toHaveLength(1);
    expect(rows.find((row) => row.id === 'session-2')?.revokedAt).toBeNull();
  });

  it('lets only one of two simultaneous step-up requests create a pending challenge', async () => {
    seedPassword('session-1', 'old-secret');

    const results = await Promise.allSettled([
      service.beginMfaChallenge(
        { ...user, sessionId: 'session-1' },
        'old-secret',
        response,
      ),
      service.beginMfaChallenge(
        { ...user, sessionId: 'session-1' },
        'old-secret',
        response,
      ),
    ]);

    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      rows.filter(
        (row) =>
          row.assurance === SessionAssurance.MFA_PENDING && !row.revokedAt,
      ),
    ).toHaveLength(1);
  });

  it('still revokes other sessions when a normally revoked refresh token is replayed', async () => {
    seedPassword('session-1', 'stolen');
    seedPassword('session-2', 'other-secret');
    rows[0].revokedAt = new Date();

    await expect(service.refresh('stolen', response)).rejects.toThrow(
      'Refresh token reuse detected',
    );

    expect(rows[1].revokedAt).toBeInstanceOf(Date);
    expect(cookies.setAccessCookie).not.toHaveBeenCalled();
  });

  it('leaves a different live session alone when a replaced cookie is presented', async () => {
    seedPassword('session-1', 'old-secret');
    seedPassword('session-2', 'other-secret');
    rows[1].assurance = SessionAssurance.MFA_VERIFIED;

    await service.beginMfaChallenge(
      { ...user, sessionId: 'session-1' },
      'old-secret',
      response,
    );
    await expect(service.refresh('other-secret', response)).resolves.toEqual({
      ok: true,
    });

    expect(rows.find((row) => row.id === 'session-2')?.revokedAt).toBeNull();
    const pending = rows.find(
      (row) => row.assurance === SessionAssurance.MFA_PENDING,
    );
    expect(pending?.revokedAt).toBeNull();
  });

  it('revokes the replacement challenge when logout presents the replaced cookie', async () => {
    seedPassword('session-1', 'old-secret');
    await service.beginMfaChallenge(
      { ...user, sessionId: 'session-1' },
      'old-secret',
      response,
    );

    await expect(
      service.logout('old-secret', response, undefined),
    ).resolves.toEqual({ ok: true });

    expect(
      rows.find((row) => row.assurance === SessionAssurance.MFA_PENDING)
        ?.revokedAt,
    ).toBeInstanceOf(Date);
  });

  it('does not turn an expired pending challenge into a verified session', async () => {
    rows.push({
      id: 'pending-1',
      userId: user.id,
      tokenHash: hashRefreshToken('discarded'),
      assurance: SessionAssurance.MFA_PENDING,
      revokedAt: null,
      replacedBySessionId: null,
      expiresAt: new Date('2020-01-01T00:00:00.000Z'),
    });

    await expect(
      service.completeVerifiedSession(
        { ...user, sessionId: 'pending-1' },
        'pending-1',
        response,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(
      rows.some((row) => row.assurance === SessionAssurance.MFA_VERIFIED),
    ).toBe(false);
  });

  it('turns a live pending challenge into an MFA-verified session', async () => {
    rows.push({
      id: 'pending-1',
      userId: user.id,
      tokenHash: hashRefreshToken('discarded'),
      assurance: SessionAssurance.MFA_PENDING,
      revokedAt: null,
      replacedBySessionId: null,
      expiresAt: new Date('2030-01-01T00:00:00.000Z'),
    });

    await service.completeVerifiedSession(
      { ...user, sessionId: 'pending-1' },
      'pending-1',
      response,
    );

    expect(
      rows.find((row) => row.id === 'pending-1')?.revokedAt,
    ).toBeInstanceOf(Date);
    expect(
      rows.some(
        (row) =>
          row.assurance === SessionAssurance.MFA_VERIFIED &&
          row.revokedAt === null &&
          row.userId === user.id,
      ),
    ).toBe(true);
    expect(cookies.setAuthCookies).toHaveBeenCalled();
  });
});
