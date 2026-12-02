import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import type { Request, Response } from 'express';
import { Prisma } from '@contexual/database';
import { clientIp } from '../config/trust-proxy';
import { PrismaService } from '../database/prisma.service';
import { RATE_LIMITS } from '../rate-limit/rate-limit.policies';
import {
  RateLimitExceededException,
  RateLimitService,
} from '../rate-limit/rate-limit.service';
import { SessionsService } from '../sessions/sessions.service';
import { UsersService } from '../users/users.service';
import { AuthCookieService } from './auth-cookie.service';
import {
  MFA_GOOGLE_PROOF_COOKIE,
  PASSWORD_SETUP_PROOF_COOKIE,
  type AuthUser,
} from './auth.types';
import { hashPassword, hashRefreshToken } from './auth.utils';
import {
  GOOGLE_JWKS_URL,
  GOOGLE_OAUTH_COOKIE,
  GOOGLE_TOKEN_URL,
  authScreen,
  createOauthState,
  createPkcePair,
  googleAuthorizeUrl,
  openOauthTicket,
  resolveGoogleAccount,
  safeReturnPath,
  sealOauthTicket,
  verifyGoogleIdToken,
  type GoogleAuthScreen,
  type GoogleIdentity,
  type JsonWebKeyWithKid,
} from './google-oauth';

const OAUTH_COOKIE_PATH = '/api/auth/google';
type GoogleErrorCode =
  | 'google_cancelled'
  | 'google_failed'
  | 'google_unverified'
  | 'google_conflict'
  | 'google_unavailable'
  | 'google_rate_limited';

type GoogleConfig = {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
};

@Injectable()
export class GoogleAuthService {
  private readonly logger = new Logger(GoogleAuthService.name);
  private jwks: { keys: JsonWebKeyWithKid[]; expiresAt: number } | null = null;

  constructor(
    private readonly usersService: UsersService,
    private readonly sessionsService: SessionsService,
    private readonly authCookieService: AuthCookieService,
    private readonly rateLimits: RateLimitService,
    private readonly prisma: PrismaService,
  ) {}

  async begin(
    res: Response,
    from: string | undefined,
    screenValue: string | undefined,
    ip: string,
  ): Promise<void> {
    const screen = authScreen(screenValue);
    if (!(await this.allow(res, screen, ip))) return;

    const config = this.config();
    const secret = process.env.JWT_SECRET?.trim();
    if (!config || !secret) {
      this.redirectError(res, screen, 'google_unavailable');
      return;
    }

    const { verifier, challenge } = createPkcePair();
    const state = createOauthState();
    res.cookie(
      GOOGLE_OAUTH_COOKIE,
      sealOauthTicket(
        {
          state,
          verifier,
          returnPath: safeReturnPath(from),
          screen,
        },
        secret,
      ),
      {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: OAUTH_COOKIE_PATH,
        maxAge: 10 * 60 * 1000,
      },
    );
    res.redirect(
      googleAuthorizeUrl({
        clientId: config.clientId,
        redirectUri: config.redirectUri,
        state,
        codeChallenge: challenge,
      }),
    );
  }

  async complete(req: Request, res: Response): Promise<void> {
    const secret = process.env.JWT_SECRET?.trim() ?? '';
    const ticket = openOauthTicket(this.readCookie(req), secret);
    const screen = ticket?.screen ?? authScreen(undefined);
    this.clearOauthCookie(res);

    const queryError = this.queryValue(req, 'error');
    if (queryError === 'access_denied') {
      this.redirectError(res, screen, 'google_cancelled');
      return;
    }
    if (queryError) {
      this.redirectError(res, screen, 'google_failed');
      return;
    }

    const code = this.queryValue(req, 'code');
    const state = this.queryValue(req, 'state');
    if (!ticket || !code || state !== ticket.state) {
      if (ticket && accountProof(ticket.purpose)) {
        res.redirect(
          this.appUrl(accountProofRedirect(ticket.purpose, 'rejected')),
        );
        return;
      }
      this.redirectError(res, screen, 'google_failed');
      return;
    }
    if (!(await this.allow(res, screen, clientIp(req)))) return;

    const config = this.config();
    if (!config || !secret) {
      this.redirectError(res, screen, 'google_unavailable');
      return;
    }

    try {
      const idToken = await this.exchangeCode(config, code, ticket.verifier);
      const identity = verifyGoogleIdToken({
        idToken,
        clientId: config.clientId,
        keys: await this.signingKeys(),
        nonce: accountProof(ticket.purpose) ? ticket.nonce : undefined,
      });
      if (accountProof(ticket.purpose)) {
        await this.finishAccountProof(res, ticket, identity);
        return;
      }
      const user = await this.signInIdentity(identity);
      if (user === 'unverified' || user === 'conflict' || !user) {
        this.redirectError(
          res,
          screen,
          user === 'unverified'
            ? 'google_unverified'
            : user === 'conflict'
              ? 'google_conflict'
              : 'google_failed',
        );
        return;
      }
      await this.startCustomerSession(user, res, ticket.returnPath ?? null);
    } catch (error) {
      this.logger.warn(
        `Google sign-in failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
      if (accountProof(ticket?.purpose)) {
        res.redirect(
          this.appUrl(accountProofRedirect(ticket?.purpose, 'rejected')),
        );
        return;
      }
      this.redirectError(res, screen, 'google_failed');
    }
  }

  /**
   * Starts a fresh Google prompt for an account that has no chosen password.
   * The callback does not sign the person in and does not change MFA by itself.
   */
  async beginMfaReauth(user: AuthUser, res: Response): Promise<void> {
    const account = await this.accountForProof(user);
    if (
      user.impersonation ||
      !account ||
      account.hasChosenPassword ||
      !account.googleSub
    ) {
      res.redirect(
        this.appUrl(
          user.impersonation
            ? '/dashboard/settings?mfaGoogle=forbidden'
            : '/dashboard/settings?mfaGoogle=unavailable',
        ),
      );
      return;
    }
    await this.startAccountProof(user, res, 'mfa_reauth');
  }

  /**
   * Fresh Google check for choosing a password. It does not sign the person
   * in and does not disable MFA. Ambiguous legacy accounts use this because
   * a linked Google identity is not enough to mark them passwordless.
   */
  async beginPasswordSetup(user: AuthUser, res: Response): Promise<void> {
    const account = await this.accountForProof(user);
    if (user.impersonation || !account?.googleSub) {
      res.redirect(
        this.appUrl(
          user.impersonation
            ? '/dashboard/settings?passwordGoogle=forbidden'
            : '/dashboard/settings?passwordGoogle=unavailable',
        ),
      );
      return;
    }
    await this.startAccountProof(user, res, 'password_setup');
  }

  private async accountForProof(user: AuthUser) {
    return this.prisma.user.findUnique({
      where: { id: user.id },
      select: { hasChosenPassword: true, googleSub: true },
    });
  }

  private async startAccountProof(
    user: AuthUser,
    res: Response,
    purpose: 'mfa_reauth' | 'password_setup',
  ): Promise<void> {
    const config = this.config();
    const secret = process.env.JWT_SECRET?.trim();
    if (!config || !secret) {
      res.redirect(this.appUrl(accountProofRedirect(purpose, 'unavailable')));
      return;
    }
    const nonce = randomBytes(32).toString('base64url');
    const { verifier, challenge } = createPkcePair();
    const state = createOauthState();
    await this.prisma.mfaGoogleReauth.deleteMany({
      where: {
        userId: user.id,
        OR: [{ expiresAt: { lt: new Date() } }, { consumedAt: { not: null } }],
      },
    });
    await this.prisma.mfaGoogleReauth.create({
      data: {
        userId: user.id,
        nonceHash: hashRefreshToken(nonce),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });
    res.cookie(
      GOOGLE_OAUTH_COOKIE,
      sealOauthTicket(
        {
          state,
          verifier,
          returnPath: '/dashboard/settings',
          screen: 'login',
          purpose,
          reauthUserId: user.id,
          nonce,
        },
        secret,
      ),
      {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: OAUTH_COOKIE_PATH,
        maxAge: 10 * 60 * 1000,
      },
    );
    res.redirect(
      googleAuthorizeUrl({
        clientId: config.clientId,
        redirectUri: config.redirectUri,
        state,
        codeChallenge: challenge,
        prompt: 'login',
        nonce,
      }),
    );
  }

  private async finishAccountProof(
    res: Response,
    ticket: {
      purpose?: 'login' | 'mfa_reauth' | 'password_setup';
      reauthUserId?: string;
      nonce?: string;
    },
    identity: GoogleIdentity,
  ): Promise<void> {
    const userId = ticket.reauthUserId ?? '';
    const nonce = ticket.nonce ?? '';
    const consumed = await this.prisma.mfaGoogleReauth.updateMany({
      where: {
        userId,
        nonceHash: hashRefreshToken(nonce),
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { consumedAt: new Date() },
    });
    const account = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { googleSub: true, hasChosenPassword: true },
    });
    const purpose =
      ticket.purpose === 'password_setup' ? 'password_setup' : 'mfa_reauth';
    if (
      consumed.count !== 1 ||
      !account ||
      !account.googleSub ||
      account.googleSub !== identity.sub ||
      (purpose === 'mfa_reauth' && account.hasChosenPassword)
    ) {
      res.redirect(this.appUrl(accountProofRedirect(purpose, 'rejected')));
      return;
    }

    const token = randomBytes(32).toString('base64url');
    await this.prisma.mfaGoogleReauthProof.create({
      data: {
        userId,
        tokenHash: hashRefreshToken(token),
        purpose: purpose === 'password_setup' ? 'password_setup' : 'mfa',
        expiresAt: new Date(Date.now() + 5 * 60 * 1000),
      },
    });
    const cookie =
      purpose === 'password_setup'
        ? PASSWORD_SETUP_PROOF_COOKIE
        : MFA_GOOGLE_PROOF_COOKIE;
    res.cookie(cookie, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 5 * 60 * 1000,
    });
    res.redirect(this.appUrl(accountProofRedirect(purpose, 'confirmed')));
  }

  async startCustomerSession(
    user: AuthUser,
    res: Response,
    returnPath: string | null,
  ): Promise<void> {
    const established = await this.sessionsService.establishSession(user, res);
    if (established.kind === 'mfa_pending') {
      res.redirect(this.appUrl('/login?mfa=required'));
      return;
    }
    const destination =
      returnPath ?? this.authCookieService.getPostAuthRedirect(user);
    res.redirect(this.appUrl(destination));
  }

  private async signInIdentity(identity: GoogleIdentity) {
    const bySub = await this.usersService.findByGoogleSub(identity.sub);
    const byEmail = await this.usersService.findByEmailWithMemberships(
      identity.email,
    );
    const action = resolveGoogleAccount(
      identity,
      bySub
        ? {
            id: bySub.id,
            googleSub: identity.sub,
            emailVerifiedAt: bySub.emailVerifiedAt,
          }
        : null,
      byEmail
        ? {
            id: byEmail.id,
            googleSub: byEmail.googleSub ?? null,
            emailVerifiedAt: byEmail.emailVerifiedAt,
          }
        : null,
    );

    if (action.type === 'reject') return action.reason;
    if (action.type === 'sign-in') {
      if (!action.link && !action.verifyEmail) {
        return (
          (await this.usersService.findByIdWithMemberships(action.userId)) ??
          bySub ??
          byEmail
        );
      }
      return this.usersService.linkGoogleAccount(
        action.userId,
        identity.sub,
        action.verifyEmail,
      );
    }

    try {
      return await this.usersService.createGoogleUser(
        identity.name,
        identity.email,
        await hashPassword(randomBytes(48).toString('base64url')),
        identity.sub,
      );
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      ) {
        throw error;
      }
      const existing = await this.usersService.findByGoogleSub(identity.sub);
      if (existing) return existing;
      const raced = await this.usersService.findByEmailWithMemberships(
        identity.email,
      );
      if (!raced || (raced.googleSub && raced.googleSub !== identity.sub)) {
        return 'conflict' as const;
      }
      return this.usersService.linkGoogleAccount(
        raced.id,
        identity.sub,
        raced.emailVerifiedAt === null,
      );
    }
  }

  private async allow(
    res: Response,
    screen: GoogleAuthScreen,
    ip: string,
  ): Promise<boolean> {
    try {
      await this.rateLimits.consume(RATE_LIMITS.googleAuthIp, ip);
      return true;
    } catch (error) {
      if (error instanceof RateLimitExceededException) {
        this.redirectError(res, screen, 'google_rate_limited');
        return false;
      }
      throw error;
    }
  }

  private async exchangeCode(
    config: GoogleConfig,
    code: string,
    verifier: string,
  ): Promise<string> {
    const response = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: verifier,
      }),
    });
    const body = (await response.json()) as { id_token?: unknown };
    if (!response.ok || typeof body.id_token !== 'string') {
      throw new Error('Google token exchange failed');
    }
    return body.id_token;
  }

  private async signingKeys(): Promise<JsonWebKeyWithKid[]> {
    const now = Date.now();
    if (this.jwks && this.jwks.expiresAt > now) return this.jwks.keys;

    const response = await fetch(GOOGLE_JWKS_URL);
    if (!response.ok) throw new Error('Google signing keys are unavailable');
    const body = (await response.json()) as { keys?: JsonWebKeyWithKid[] };
    const keys = (body.keys ?? []).filter(
      (key): key is JsonWebKeyWithKid =>
        key.kty === 'RSA' && typeof key.kid === 'string' && key.kid.length > 0,
    );
    if (keys.length === 0) throw new Error('Google signing keys are empty');
    this.jwks = { keys, expiresAt: now + 60 * 60 * 1000 };
    return keys;
  }

  private config(): GoogleConfig | null {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim() ?? '';
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() ?? '';
    if (!clientId || !clientSecret) return null;
    const redirectUri =
      process.env.GOOGLE_CALLBACK_URL?.trim() ||
      `${this.webOrigin()}/api/auth/google/callback`;
    return { clientId, clientSecret, redirectUri };
  }

  private redirectError(
    res: Response,
    screen: GoogleAuthScreen,
    code: GoogleErrorCode,
  ): void {
    const page = screen === 'signup' ? '/signup' : '/login';
    res.redirect(this.appUrl(`${page}?error=${code}`));
  }

  private appUrl(path: string): string {
    return `${this.webOrigin()}${path.startsWith('/') ? path : '/login'}`;
  }

  private webOrigin(): string {
    return (process.env.WEB_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  }

  private queryValue(req: Request, key: string): string {
    const value: unknown = req.query[key];
    return typeof value === 'string' ? value : '';
  }

  private readCookie(req: Request): string | undefined {
    const value: unknown = req.cookies?.[GOOGLE_OAUTH_COOKIE];
    return typeof value === 'string' ? value : undefined;
  }

  private clearOauthCookie(res: Response): void {
    res.clearCookie(GOOGLE_OAUTH_COOKIE, { path: OAUTH_COOKIE_PATH });
  }
}

function accountProof(
  purpose: string | undefined,
): purpose is 'mfa_reauth' | 'password_setup' {
  return purpose === 'mfa_reauth' || purpose === 'password_setup';
}

function accountProofRedirect(
  purpose: string | undefined,
  result: 'confirmed' | 'rejected' | 'unavailable',
): string {
  const key = purpose === 'password_setup' ? 'passwordGoogle' : 'mfaGoogle';
  return `/dashboard/settings?${key}=${result}`;
}
