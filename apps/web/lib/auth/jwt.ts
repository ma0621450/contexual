import { SignJWT, jwtVerify } from 'jose';
import type { AccessTokenPayload } from './constants';

function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET is not configured');
  }
  return new TextEncoder().encode(secret);
}

export async function signAccessToken(
  payload: AccessTokenPayload,
): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(process.env.ACCESS_TOKEN_EXPIRY ?? '15m')
    .sign(getJwtSecret());
}

export function readAccessSession(payload: {
  purpose?: unknown;
  sub?: unknown;
  email?: unknown;
  emailVerified?: unknown;
  hasMembership?: unknown;
  sessionVersion?: unknown;
}): AccessTokenPayload | null {
  if (payload.purpose === 'mfa_pending') return null;
  if (typeof payload.sub !== 'string' || typeof payload.email !== 'string') {
    return null;
  }
  return {
    sub: payload.sub,
    email: payload.email,
    emailVerified: Boolean(payload.emailVerified),
    hasMembership: Boolean(payload.hasMembership),
    sessionVersion: Number(payload.sessionVersion),
  };
}

export async function verifyAccessToken(
  token: string,
): Promise<AccessTokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecret());
    return readAccessSession(payload);
  } catch {
    return null;
  }
}
