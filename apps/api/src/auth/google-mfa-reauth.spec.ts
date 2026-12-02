import { createSign, generateKeyPairSync } from 'crypto';
import { GoogleAuthService } from './google-auth.service';
import {
  GOOGLE_JWKS_URL,
  GOOGLE_OAUTH_COOKIE,
  GOOGLE_TOKEN_URL,
  type JsonWebKeyWithKid,
} from './google-oauth';
import { hashRefreshToken } from './auth.utils';
import type { AuthUser } from './auth.types';

function signedToken(claims: Record<string, unknown>): {
  token: string;
  jwk: JsonWebKeyWithKid;
} {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', kid: 'key-1', typ: 'JWT' }),
  ).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  return {
    token: `${header}.${body}.${signer.sign(privateKey).toString('base64url')}`,
    jwk: { ...publicKey.export({ format: 'jwk' }), kid: 'key-1' },
  };
}

describe('Google MFA reauthentication', () => {
  const originalFetch = global.fetch;
  const sessions = { establishSession: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.GOOGLE_CLIENT_ID = 'client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'client-secret';
    process.env.JWT_SECRET = 'test-secret';
    process.env.WEB_URL = 'http://localhost:3000';
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  function harness() {
    let stored: { userId: string; nonceHash: string } | null = null;
    let consumed = false;
    const prisma = {
      user: {
        findUnique: jest.fn(() =>
          Promise.resolve({
            hasChosenPassword: false,
            googleSub: 'google-sub',
          }),
        ),
      },
      mfaGoogleReauth: {
        deleteMany: jest.fn(),
        create: jest.fn(
          ({ data }: { data: { userId: string; nonceHash: string } }) => {
            stored = data;
            consumed = false;
            return Promise.resolve(data);
          },
        ),
        updateMany: jest.fn(
          ({ where }: { where: { userId: string; nonceHash: string } }) => {
            if (
              !stored ||
              consumed ||
              where.userId !== stored.userId ||
              where.nonceHash !== stored.nonceHash
            ) {
              return Promise.resolve({ count: 0 });
            }
            consumed = true;
            return Promise.resolve({ count: 1 });
          },
        ),
      },
      mfaGoogleReauthProof: { create: jest.fn() },
    };
    const service = new GoogleAuthService(
      {} as never,
      sessions as never,
      {} as never,
      { consume: jest.fn() } as never,
      prisma as never,
    );
    const jar: Record<string, string> = {};
    const res = {
      cookie: jest.fn((name: string, value: string) => {
        jar[name] = value;
      }),
      clearCookie: jest.fn((name: string) => {
        delete jar[name];
      }),
      redirect: jest.fn<void, [string]>(),
    };
    return { prisma, service, jar, res };
  }

  async function start(userId = 'user-1') {
    const { prisma, service, jar, res } = harness();
    const user = {
      id: userId,
      email: 'ada@example.com',
      name: 'Ada',
      emailVerifiedAt: new Date(),
      sessionVersion: 1,
      activeOrganizationId: null,
      memberships: [],
    } as AuthUser;
    await service.beginMfaReauth(user, res as never);
    const started = new URL(String(res.redirect.mock.calls[0]?.[0]));
    return { prisma, service, jar, res, started };
  }

  function callback(
    jar: Record<string, string>,
    started: URL,
    claims: Record<string, unknown>,
  ) {
    const signed = signedToken({
      iss: 'https://accounts.google.com',
      aud: 'client-id',
      exp: Math.floor(Date.now() / 1000) + 60,
      email: 'ada@example.com',
      email_verified: true,
      ...claims,
    });
    global.fetch = jest.fn((url: string | URL) => {
      const href = String(url);
      if (href === GOOGLE_TOKEN_URL) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ id_token: signed.token }),
        });
      }
      if (href === GOOGLE_JWKS_URL) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ keys: [signed.jwk] }),
        });
      }
      return Promise.reject(new Error(`unexpected fetch ${href}`));
    }) as typeof fetch;
    return {
      cookies: { [GOOGLE_OAUTH_COOKIE]: jar[GOOGLE_OAUTH_COOKIE] },
      query: { code: 'auth-code', state: started.searchParams.get('state') },
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
    };
  }

  it('starts a fresh Google prompt and does not sign the user in', async () => {
    const { started, prisma, jar } = await start();
    expect(started.searchParams.get('prompt')).toBe('login');
    expect(started.searchParams.get('nonce')).toBeTruthy();
    expect(jar[GOOGLE_OAUTH_COOKIE]).toBeTruthy();
    const created = prisma.mfaGoogleReauth.create.mock.calls as Array<
      [{ data: { userId: string; nonceHash: string } }]
    >;
    expect(created[0]?.[0].data.userId).toBe('user-1');
    expect(created[0]?.[0].data.nonceHash).toBe(
      hashRefreshToken(started.searchParams.get('nonce') ?? ''),
    );
    expect(sessions.establishSession).not.toHaveBeenCalled();
  });

  it('rejects a Google identity with the wrong subject and still consumes the nonce', async () => {
    const { service, jar, res, started, prisma } = await start();
    const req = callback(jar, started, {
      sub: 'someone-else',
      nonce: started.searchParams.get('nonce'),
    });
    res.redirect.mockClear();
    await service.complete(req as never, res as never);
    expect(prisma.mfaGoogleReauth.updateMany).toHaveBeenCalled();
    expect(prisma.mfaGoogleReauthProof.create).not.toHaveBeenCalled();
    expect(String(res.redirect.mock.calls[0]?.[0])).toContain(
      'mfaGoogle=rejected',
    );
    expect(sessions.establishSession).not.toHaveBeenCalled();
  });

  it('rejects an invalid, expired, replayed, or wrong-user nonce', async () => {
    const invalid = await start();
    await invalid.service.complete(
      callback(invalid.jar, invalid.started, {
        sub: 'google-sub',
        nonce: 'not-the-nonce',
      }) as never,
      invalid.res as never,
    );
    expect(invalid.prisma.mfaGoogleReauth.updateMany).not.toHaveBeenCalled();
    expect(String(invalid.res.redirect.mock.calls.at(-1)?.[0])).toContain(
      'mfaGoogle=rejected',
    );

    const expired = await start();
    expired.prisma.mfaGoogleReauth.updateMany.mockResolvedValue({ count: 0 });
    await expired.service.complete(
      callback(expired.jar, expired.started, {
        sub: 'google-sub',
        nonce: expired.started.searchParams.get('nonce'),
      }) as never,
      expired.res as never,
    );
    expect(expired.prisma.mfaGoogleReauthProof.create).not.toHaveBeenCalled();

    const replay = await start();
    const good = callback(replay.jar, replay.started, {
      sub: 'google-sub',
      nonce: replay.started.searchParams.get('nonce'),
    });
    await replay.service.complete(good as never, replay.res as never);
    expect(replay.prisma.mfaGoogleReauthProof.create).toHaveBeenCalledTimes(1);
    replay.res.redirect.mockClear();
    await replay.service.complete(good as never, replay.res as never);
    expect(replay.prisma.mfaGoogleReauthProof.create).toHaveBeenCalledTimes(1);
    expect(String(replay.res.redirect.mock.calls.at(-1)?.[0])).toContain(
      'mfaGoogle=rejected',
    );

    const wrongUser = await start('user-1');
    const other = await start('user-2');
    await wrongUser.service.complete(
      callback(other.jar, other.started, {
        sub: 'google-sub',
        nonce: other.started.searchParams.get('nonce'),
      }) as never,
      wrongUser.res as never,
    );
    expect(wrongUser.prisma.mfaGoogleReauthProof.create).not.toHaveBeenCalled();
  });

  it('issues a proof bound to the same user when the subject and nonce match', async () => {
    const { service, jar, res, started, prisma } = await start();
    await service.complete(
      callback(jar, started, {
        sub: 'google-sub',
        nonce: started.searchParams.get('nonce'),
      }) as never,
      res as never,
    );
    const proofs = prisma.mfaGoogleReauthProof.create.mock.calls as Array<
      [{ data: { userId: string } }]
    >;
    expect(proofs[0]?.[0].data.userId).toBe('user-1');
    expect(String(res.redirect.mock.calls.at(-1)?.[0])).toContain(
      'mfaGoogle=confirmed',
    );
    expect(sessions.establishSession).not.toHaveBeenCalled();
  });
});
