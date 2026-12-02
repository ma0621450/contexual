import { createSign, generateKeyPairSync } from 'crypto';
import {
  createOauthState,
  createPkcePair,
  googleDisplayName,
  openOauthTicket,
  resolveGoogleAccount,
  safeReturnPath,
  sealOauthTicket,
  verifyGoogleIdToken,
  type GoogleIdentity,
  type JsonWebKeyWithKid,
} from './google-oauth';

const SECRET = 'test-secret';

function signedToken(
  claims: Record<string, unknown>,
  kid = 'key-1',
): { token: string; jwk: JsonWebKeyWithKid } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }),
  ).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${body}`);
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');
  return {
    token: `${header}.${body}.${signature}`,
    jwk: { ...publicKey.export({ format: 'jwk' }), kid },
  };
}

const verifiedIdentity = (overrides: Partial<GoogleIdentity> = {}): GoogleIdentity => ({
  sub: 'google-sub',
  email: 'ada@example.com',
  emailVerified: true,
  name: 'Ada Lovelace',
  ...overrides,
});

describe('Google OAuth helpers', () => {
  it('keeps the PKCE challenge bound to the verifier', () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier).not.toBe(challenge);
    expect(createOauthState()).not.toBe(createOauthState());
  });

  it('rejects a tampered or expired OAuth ticket', () => {
    const sealed = sealOauthTicket(
      {
        state: 'state',
        verifier: 'verifier',
        returnPath: '/onboarding?invite=1',
        screen: 'signup',
      },
      SECRET,
      1_000,
    );
    expect(openOauthTicket(sealed, SECRET, 1_000)?.screen).toBe('signup');
    expect(openOauthTicket(sealed, SECRET, 1_000 + 10 * 60 * 1000)).toBeNull();
    expect(openOauthTicket(`${sealed}x`, SECRET, 1_000)).toBeNull();
    expect(openOauthTicket(sealed, 'other-secret', 1_000)).toBeNull();
  });

  it('allows only same-origin return paths', () => {
    expect(safeReturnPath('/dashboard')).toBe('/dashboard');
    expect(safeReturnPath('https://evil.example')).toBeNull();
    expect(safeReturnPath('//evil.example')).toBeNull();
  });

  it('verifies a Google ID token and rejects a bad signature', () => {
    const now = 1_700_000_000;
    const { token, jwk } = signedToken({
      iss: 'https://accounts.google.com',
      aud: 'client-id',
      exp: now + 60,
      sub: 'sub-1',
      email: 'Ada@Example.com',
      email_verified: true,
      name: 'Ada Lovelace',
    });
    expect(
      verifyGoogleIdToken({
        idToken: token,
        clientId: 'client-id',
        keys: [jwk],
        now,
      }),
    ).toEqual({
      sub: 'sub-1',
      email: 'ada@example.com',
      emailVerified: true,
      name: 'Ada Lovelace',
    });

    const forged = signedToken(
      {
        iss: 'https://accounts.google.com',
        aud: 'client-id',
        exp: now + 60,
        sub: 'sub-1',
        email: 'ada@example.com',
        email_verified: true,
      },
      'other-key',
    );
    expect(() =>
      verifyGoogleIdToken({
        idToken: forged.token,
        clientId: 'client-id',
        keys: [jwk],
        now,
      }),
    ).toThrow('signing key');

    const nonceToken = signedToken({
      iss: 'https://accounts.google.com',
      aud: 'client-id',
      exp: now + 60,
      sub: 'sub-1',
      email: 'ada@example.com',
      email_verified: true,
      nonce: 'expected-nonce',
    });
    expect(() =>
      verifyGoogleIdToken({
        idToken: nonceToken.token,
        clientId: 'client-id',
        keys: [nonceToken.jwk],
        now,
        nonce: 'other-nonce',
      }),
    ).toThrow('claims are invalid');
    expect(
      verifyGoogleIdToken({
        idToken: nonceToken.token,
        clientId: 'client-id',
        keys: [nonceToken.jwk],
        now,
        nonce: 'expected-nonce',
      }).sub,
    ).toBe('sub-1');
  });

  it('creates a new account only for a verified unknown email', () => {
    expect(resolveGoogleAccount(verifiedIdentity(), null, null)).toEqual({
      type: 'create',
    });
    expect(
      resolveGoogleAccount(verifiedIdentity({ emailVerified: false }), null, null),
    ).toEqual({ type: 'reject', reason: 'unverified' });
  });

  it('links a verified Google email to an existing password account', () => {
    expect(
      resolveGoogleAccount(verifiedIdentity(), null, {
        id: 'user-1',
        googleSub: null,
        emailVerifiedAt: null,
      }),
    ).toEqual({
      type: 'sign-in',
      userId: 'user-1',
      link: true,
      verifyEmail: true,
    });
  });

  it('signs in an already linked Google subject without taking another email', () => {
    expect(
      resolveGoogleAccount(verifiedIdentity({ emailVerified: false }), {
        id: 'user-1',
        googleSub: 'google-sub',
        emailVerifiedAt: new Date(),
      }, {
        id: 'user-2',
        googleSub: null,
        emailVerifiedAt: new Date(),
      }),
    ).toEqual({
      type: 'sign-in',
      userId: 'user-1',
      link: false,
      verifyEmail: false,
    });
  });

  it('refuses to attach a Google subject that belongs to someone else', () => {
    expect(
      resolveGoogleAccount(verifiedIdentity(), null, {
        id: 'user-1',
        googleSub: 'different-sub',
        emailVerifiedAt: new Date(),
      }),
    ).toEqual({ type: 'reject', reason: 'conflict' });
  });

  it('falls back to a short display name', () => {
    expect(googleDisplayName('  Ada   Lovelace  ', 'ada@example.com')).toBe(
      'Ada Lovelace',
    );
    expect(googleDisplayName('', 'ada@example.com')).toBe('ada');
  });
});
