import {
  createHash,
  createHmac,
  createPublicKey,
  createVerify,
  randomBytes,
  timingSafeEqual,
} from 'crypto';

export const GOOGLE_OAUTH_COOKIE = 'contexual_google_oauth';
export const GOOGLE_AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';

const OAUTH_TTL_MS = 10 * 60 * 1000;
const GOOGLE_ISSUERS = new Set([
  'https://accounts.google.com',
  'accounts.google.com',
]);

export type GoogleAuthScreen = 'login' | 'signup';

export type GoogleIdentity = {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
};

export type LinkedGoogleAccount = {
  id: string;
  googleSub: string | null;
  emailVerifiedAt: Date | null;
};

export type GoogleAccountAction =
  | {
      type: 'sign-in';
      userId: string;
      link: boolean;
      verifyEmail: boolean;
    }
  | { type: 'create' }
  | { type: 'reject'; reason: 'unverified' | 'conflict' };

type OauthTicket = {
  state: string;
  verifier: string;
  returnPath: string | null;
  screen: GoogleAuthScreen;
  exp: number;
  /** Absent on ordinary sign-in tickets. */
  purpose?: 'login' | 'mfa_reauth' | 'password_setup';
  reauthUserId?: string;
  nonce?: string;
};

type JwtHeader = { alg?: string; kid?: string };
type JwtClaims = {
  iss?: string;
  aud?: string | string[];
  exp?: number;
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  nonce?: string;
};

function sameString(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
}

export type JsonWebKeyWithKid = {
  kid: string;
  kty: string;
  n?: string;
  e?: string;
  alg?: string;
  use?: string;
};

export function safeReturnPath(value: string | undefined): string | null {
  if (
    !value ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return null;
  }
  return value;
}

export function authScreen(value: string | undefined): GoogleAuthScreen {
  return value === 'signup' ? 'signup' : 'login';
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function createOauthState(): string {
  return randomBytes(32).toString('base64url');
}

export function sealOauthTicket(
  ticket: Omit<OauthTicket, 'exp'> & { exp?: number },
  secret: string,
  now = Date.now(),
): string {
  const body = Buffer.from(
    JSON.stringify({ ...ticket, exp: ticket.exp ?? now + OAUTH_TTL_MS }),
  ).toString('base64url');
  const mac = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${mac}`;
}

export function openOauthTicket(
  sealed: string | undefined,
  secret: string,
  now = Date.now(),
): OauthTicket | null {
  if (!sealed) return null;
  const separator = sealed.lastIndexOf('.');
  if (separator <= 0) return null;
  const body = sealed.slice(0, separator);
  const mac = sealed.slice(separator + 1);
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const macBuffer = Buffer.from(mac);
  const expectedBuffer = Buffer.from(expected);
  if (
    macBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(macBuffer, expectedBuffer)
  ) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8'),
    ) as Partial<OauthTicket>;
    if (
      typeof parsed.state !== 'string' ||
      typeof parsed.verifier !== 'string' ||
      typeof parsed.exp !== 'number' ||
      parsed.exp <= now ||
      (parsed.screen !== 'login' && parsed.screen !== 'signup') ||
      (parsed.returnPath !== null && typeof parsed.returnPath !== 'string') ||
      (parsed.purpose !== undefined &&
        parsed.purpose !== 'login' &&
        parsed.purpose !== 'mfa_reauth' &&
        parsed.purpose !== 'password_setup') ||
      ((parsed.purpose === 'mfa_reauth' ||
        parsed.purpose === 'password_setup') &&
        (typeof parsed.reauthUserId !== 'string' ||
          parsed.reauthUserId.length === 0 ||
          typeof parsed.nonce !== 'string' ||
          parsed.nonce.length === 0))
    ) {
      return null;
    }
    return {
      state: parsed.state,
      verifier: parsed.verifier,
      returnPath: parsed.returnPath,
      screen: parsed.screen,
      exp: parsed.exp,
      purpose: parsed.purpose ?? 'login',
      reauthUserId: parsed.reauthUserId,
      nonce: parsed.nonce,
    };
  } catch {
    return null;
  }
}

export function googleAuthorizeUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  prompt?: 'select_account' | 'login';
  nonce?: string;
}): string {
  const url = new URL(GOOGLE_AUTHORIZE_URL);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid email profile');
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', input.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('prompt', input.prompt ?? 'select_account');
  if (input.nonce) url.searchParams.set('nonce', input.nonce);
  return url.toString();
}

export function googleDisplayName(name: string | undefined, email: string): string {
  const trimmed = name?.replace(/\s+/g, ' ').trim() ?? '';
  if (trimmed) return trimmed.slice(0, 100);
  const local = email.split('@')[0]?.replace(/[^\w .'-]/g, '').trim();
  return (local || 'Google user').slice(0, 100);
}

/**
 * An existing Google subject always wins. A verified Google email may link to
 * the password account with that address. An unverified Google email never
 * creates or takes over an account.
 */
export function resolveGoogleAccount(
  identity: GoogleIdentity,
  bySub: LinkedGoogleAccount | null,
  byEmail: LinkedGoogleAccount | null,
): GoogleAccountAction {
  if (bySub) {
    return { type: 'sign-in', userId: bySub.id, link: false, verifyEmail: false };
  }
  if (!identity.emailVerified) {
    return { type: 'reject', reason: 'unverified' };
  }
  if (!byEmail) {
    return { type: 'create' };
  }
  if (byEmail.googleSub && byEmail.googleSub !== identity.sub) {
    return { type: 'reject', reason: 'conflict' };
  }
  return {
    type: 'sign-in',
    userId: byEmail.id,
    link: byEmail.googleSub !== identity.sub,
    verifyEmail: byEmail.emailVerifiedAt === null,
  };
}

export function verifyGoogleIdToken(input: {
  idToken: string;
  clientId: string;
  keys: JsonWebKeyWithKid[];
  now?: number;
  /** Required for MFA reauthentication. Ordinary sign-in does not send one. */
  nonce?: string;
}): GoogleIdentity {
  const parts = input.idToken.split('.');
  if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
    throw new Error('Malformed Google ID token');
  }
  const [encodedHeader, encodedClaims, encodedSignature] = parts;
  const header = decodeJson<JwtHeader>(encodedHeader);
  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unexpected Google ID token algorithm');
  }
  const jwk = input.keys.find((key) => key.kid === header.kid);
  if (!jwk) {
    throw new Error('Google ID token signing key was not found');
  }

  const verifier = createVerify('RSA-SHA256');
  verifier.update(`${encodedHeader}.${encodedClaims}`);
  verifier.end();
  const signature = Buffer.from(encodedSignature, 'base64url');
  const verified = verifier.verify(
    createPublicKey({ key: jwk as never, format: 'jwk' }),
    signature,
  );
  if (!verified) {
    throw new Error('Google ID token signature is invalid');
  }

  const claims = decodeJson<JwtClaims>(encodedClaims);
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (
    !claims.iss ||
    !GOOGLE_ISSUERS.has(claims.iss) ||
    !audience.includes(input.clientId) ||
    typeof claims.exp !== 'number' ||
    claims.exp <= now ||
    typeof claims.sub !== 'string' ||
    claims.sub.length === 0 ||
    claims.sub.length > 255 ||
    typeof claims.email !== 'string' ||
    !claims.email.includes('@') ||
    (input.nonce !== undefined &&
      (typeof claims.nonce !== 'string' ||
        !sameString(claims.nonce, input.nonce)))
  ) {
    throw new Error('Google ID token claims are invalid');
  }

  return {
    sub: claims.sub,
    email: claims.email.trim().toLowerCase(),
    emailVerified: claims.email_verified === true || claims.email_verified === 'true',
    name: googleDisplayName(claims.name, claims.email),
  };
}

function decodeJson<T>(segment: string): T {
  return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8')) as T;
}
