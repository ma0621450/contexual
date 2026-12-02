import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Response } from 'express';
import {
  ACCESS_TOKEN_COOKIE,
  MFA_PENDING_COOKIE,
  MFA_PENDING_PURPOSE,
  REFRESH_TOKEN_COOKIE,
  type AccessTokenPayload,
  type AuthUser,
  type ImpersonationClaim,
} from './auth.types';

/** First-factor challenge lifetime. The refresh row uses the same deadline. */
export const MFA_PENDING_TTL_SECONDS = 10 * 60;

@Injectable()
export class AuthCookieService {
  constructor(
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {}

  getRefreshTokenExpiry(): Date {
    const days = Number(
      this.configService.get<string>('REFRESH_TOKEN_EXPIRY_DAYS') ?? 30,
    );
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + days);
    return expiresAt;
  }

  private getAccessTokenExpirySeconds(): number {
    const configured =
      this.configService.get<string>('ACCESS_TOKEN_EXPIRY')?.trim() ?? '15m';
    const match = /^(\d+)(s|m|h|d)?$/i.exec(configured);

    if (!match) {
      return 15 * 60;
    }

    const value = Number(match[1]);
    const unit = match[2]?.toLowerCase() ?? 's';
    const multiplier =
      {
        s: 1,
        m: 60,
        h: 60 * 60,
        d: 24 * 60 * 60,
      }[unit] ?? 1;

    return value * multiplier;
  }

  signAccessToken(user: AuthUser, sessionId?: string): string {
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
      hasMembership: user.memberships.some(
        (membership) => !membership.suspended,
      ),
      sessionVersion: user.sessionVersion,
      ...(sessionId ? { sessionId } : {}),
    };

    return this.jwtService.sign(payload, {
      expiresIn: this.getAccessTokenExpirySeconds(),
    });
  }

  /** A different purpose from a normal access token, and a shorter lifetime. */
  signPendingToken(user: AuthUser, sessionId: string): string {
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
      hasMembership: user.memberships.some(
        (membership) => !membership.suspended,
      ),
      sessionVersion: user.sessionVersion,
      sessionId,
      purpose: MFA_PENDING_PURPOSE,
    };

    return this.jwtService.sign(payload, {
      expiresIn: MFA_PENDING_TTL_SECONDS,
    });
  }

  readToken(token: string): AccessTokenPayload {
    return this.jwtService.verify<AccessTokenPayload>(token);
  }

  pendingExpiresAt(): Date {
    return new Date(Date.now() + MFA_PENDING_TTL_SECONDS * 1000);
  }

  /**
   * Impersonation sessions are access-token only and expire with the grant, so
   * they cannot be refreshed into a longer-lived session.
   */
  signImpersonationToken(
    user: AuthUser,
    impersonation: ImpersonationClaim,
    expiresInSeconds: number,
  ): string {
    const payload: AccessTokenPayload = {
      sub: user.id,
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
      hasMembership: user.memberships.some(
        (membership) => !membership.suspended,
      ),
      sessionVersion: user.sessionVersion,
      impersonation,
    };

    return this.jwtService.sign(payload, { expiresIn: expiresInSeconds });
  }

  setAuthCookies(res: Response, accessToken: string, refreshToken: string) {
    const refreshDays = Number(
      this.configService.get<string>('REFRESH_TOKEN_EXPIRY_DAYS') ?? 30,
    );
    const isProduction = process.env.NODE_ENV === 'production';

    this.setAccessCookie(res, accessToken);

    res.cookie(REFRESH_TOKEN_COOKIE, refreshToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: refreshDays * 24 * 60 * 60 * 1000,
    });
  }

  setAccessCookie(
    res: Response,
    accessToken: string,
    maxAgeSeconds = this.getAccessTokenExpirySeconds(),
  ) {
    const isProduction = process.env.NODE_ENV === 'production';

    res.cookie(ACCESS_TOKEN_COOKIE, accessToken, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: maxAgeSeconds * 1000,
    });
  }

  setPendingCookie(res: Response, token: string) {
    const isProduction = process.env.NODE_ENV === 'production';
    res.cookie(MFA_PENDING_COOKIE, token, {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      path: '/',
      maxAge: MFA_PENDING_TTL_SECONDS * 1000,
    });
  }

  clearPendingCookie(res: Response) {
    res.clearCookie(MFA_PENDING_COOKIE, this.cookieDeletionOptions());
  }

  clearAuthCookies(res: Response) {
    res.clearCookie(ACCESS_TOKEN_COOKIE, this.cookieDeletionOptions());
    this.clearRefreshCookie(res);
    this.clearPendingCookie(res);
  }

  clearRefreshCookie(res: Response) {
    res.clearCookie(REFRESH_TOKEN_COOKIE, this.cookieDeletionOptions());
  }

  /**
   * Browsers ignore a deletion that does not match the flags used when the
   * cookie was stored. Production cookies are Secure, so the deletion is too.
   */
  private cookieDeletionOptions() {
    const isProduction = process.env.NODE_ENV === 'production';
    return {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax' as const,
      path: '/',
    };
  }

  getPostAuthRedirect(user: AuthUser): string {
    if (!user.emailVerifiedAt) {
      return '/verify-email';
    }
    if (!user.memberships.some((membership) => !membership.suspended)) {
      return '/onboarding';
    }
    return '/dashboard';
  }
}
