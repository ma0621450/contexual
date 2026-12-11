import { timingSafeEqual } from 'crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { SessionAssurance, type Prisma } from '@contexual/database';
import type { Response } from 'express';
import { AuthCookieService } from '../auth/auth-cookie.service';
import { generateRefreshToken, hashRefreshToken } from '../auth/auth.utils';
import { MFA_PENDING_PURPOSE, type AuthUser } from '../auth/auth.types';
import { CustomerMfaPolicyService } from '../customer-mfa/customer-mfa-policy.service';
import { decideRefreshAssurance } from '../customer-mfa/session-assurance';
import { PrismaService } from '../database/prisma.service';

export type EstablishedSession =
  | { kind: 'full' }
  | { kind: 'mfa_pending'; totpConfirmed: boolean };

export type MfaChallengeStart =
  | { requiresMfa: false; assurance: 'PASSWORD' | 'MFA_VERIFIED' }
  | {
      requiresMfa: true;
      totpConfirmed: boolean;
      redirectTo: '/login?mfa=required';
    };

@Injectable()
export class SessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authCookieService: AuthCookieService,
    private readonly mfaPolicy: CustomerMfaPolicyService,
  ) {}

  async createSession(user: AuthUser, res: Response) {
    const refreshToken = generateRefreshToken();
    const tokenHash = hashRefreshToken(refreshToken);

    const stored = await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash,
        assurance: SessionAssurance.PASSWORD,
        expiresAt: this.authCookieService.getRefreshTokenExpiry(),
      },
    });

    const accessToken = this.authCookieService.signAccessToken(user, stored.id);
    this.authCookieService.setAuthCookies(res, accessToken, refreshToken);
  }

  /**
   * Full session when MFA is not required, or when this browser already holds
   * a live MFA_VERIFIED credential. Otherwise a short-lived MFA_PENDING
   * credential that cannot call normal customer routes or the refresh endpoint.
   */
  async establishSession(
    user: AuthUser,
    res: Response,
  ): Promise<EstablishedSession> {
    const requirement = await this.mfaPolicy.evaluate(user.id);
    if (!requirement.requiresMfa) {
      await this.createSession(user, res);
      return { kind: 'full' };
    }
    if (await this.verifiedSessionIsLive(user)) {
      this.refreshAccess(user, res, user.sessionId);
      return { kind: 'full' };
    }
    await this.createPendingSession(user, res);
    return {
      kind: 'mfa_pending',
      totpConfirmed: requirement.totpConfirmed,
    };
  }

  /**
   * Turns the caller's own live PASSWORD credential into an MFA_PENDING
   * challenge after enforcement starts. The session id comes from the
   * verified access token, and the refresh cookie must hash to that same row.
   * An MFA_VERIFIED credential is left in place.
   */
  async beginMfaChallenge(
    user: AuthUser,
    refreshToken: string | undefined,
    res: Response,
    options?: { enroll?: boolean },
  ): Promise<MfaChallengeStart> {
    if (!user.sessionId || !refreshToken) {
      throw new UnauthorizedException('MFA verification is required');
    }

    const tokenHash = hashRefreshToken(refreshToken);
    const stored = await this.prisma.refreshToken.findUnique({
      where: { id: user.sessionId },
      select: {
        id: true,
        userId: true,
        tokenHash: true,
        assurance: true,
        revokedAt: true,
        expiresAt: true,
      },
    });
    if (
      !stored ||
      stored.userId !== user.id ||
      stored.revokedAt !== null ||
      stored.expiresAt < new Date() ||
      !sameTokenHash(stored.tokenHash, tokenHash)
    ) {
      throw new UnauthorizedException('MFA verification is required');
    }
    if (stored.assurance === SessionAssurance.MFA_VERIFIED) {
      return { requiresMfa: false, assurance: 'MFA_VERIFIED' };
    }
    if (stored.assurance !== SessionAssurance.PASSWORD) {
      throw new UnauthorizedException('MFA verification is required');
    }

    const requirement = await this.mfaPolicy.evaluate(user.id);
    const voluntaryEnrollment =
      options?.enroll === true && requirement.totpConfirmed !== true;
    if (!requirement.requiresMfa && !voluntaryEnrollment) {
      return { requiresMfa: false, assurance: 'PASSWORD' };
    }

    // Optional enrollment must not replace the password session. The person
    // can cancel and return to the app with the same cookies. A required
    // step-up still revokes that credential below.
    if (!requirement.requiresMfa) {
      const pending = await this.prisma.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: hashRefreshToken(generateRefreshToken()),
          assurance: SessionAssurance.MFA_PENDING,
          expiresAt: this.authCookieService.pendingExpiresAt(),
        },
      });
      this.authCookieService.setPendingCookie(
        res,
        this.authCookieService.signPendingToken(user, pending.id),
      );
      return {
        requiresMfa: true,
        totpConfirmed: false,
        redirectTo: '/login?mfa=required',
      };
    }

    const pending = await this.prisma.$transaction(async (tx) => {
      const current = await tx.refreshToken.findUnique({
        where: { id: stored.id },
        select: {
          userId: true,
          tokenHash: true,
          assurance: true,
          revokedAt: true,
        },
      });
      if (
        !current ||
        current.userId !== user.id ||
        current.revokedAt !== null ||
        current.assurance !== SessionAssurance.PASSWORD ||
        !sameTokenHash(current.tokenHash, tokenHash)
      ) {
        throw new UnauthorizedException('MFA verification is required');
      }
      const created = await tx.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: hashRefreshToken(generateRefreshToken()),
          assurance: SessionAssurance.MFA_PENDING,
          expiresAt: this.authCookieService.pendingExpiresAt(),
        },
      });
      const revoked = await tx.refreshToken.updateMany({
        where: {
          id: stored.id,
          userId: user.id,
          tokenHash: current.tokenHash,
          assurance: SessionAssurance.PASSWORD,
          revokedAt: null,
          replacedBySessionId: null,
        },
        data: {
          revokedAt: new Date(),
          replacedBySessionId: created.id,
        },
      });
      if (revoked.count !== 1) {
        throw new UnauthorizedException('MFA verification is required');
      }
      return created;
    });

    this.authCookieService.clearAuthCookies(res);
    const pendingToken = this.authCookieService.signPendingToken(
      user,
      pending.id,
    );
    this.authCookieService.setPendingCookie(res, pendingToken);
    return {
      requiresMfa: true,
      totpConfirmed: requirement.totpConfirmed,
      redirectTo: '/login?mfa=required',
    };
  }

  /**
   * Drops an unused enrollment credential. This does not mint a session and
   * does not restore a revoked one. When policy requires MFA, the pending
   * credential stays so the person can resume, and the password session is
   * left revoked.
   */
  async cancelOptionalEnrollment(user: AuthUser, res: Response) {
    const requirement = await this.mfaPolicy.evaluate(user.id);
    if (requirement.requiresMfa) {
      return { cancelled: false, requiresMfa: true as const };
    }
    if (user.sessionId) {
      await this.prisma.refreshToken.updateMany({
        where: {
          id: user.sessionId,
          userId: user.id,
          assurance: SessionAssurance.MFA_PENDING,
          revokedAt: null,
        },
        data: { revokedAt: new Date() },
      });
    }
    this.authCookieService.clearPendingCookie(res);
    return { cancelled: true, requiresMfa: false as const };
  }

  async createPendingSession(user: AuthUser, res: Response) {
    const refreshToken = generateRefreshToken();
    const stored = await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: hashRefreshToken(refreshToken),
        assurance: SessionAssurance.MFA_PENDING,
        expiresAt: this.authCookieService.pendingExpiresAt(),
      },
    });

    this.authCookieService.clearAuthCookies(res);
    const pendingToken = this.authCookieService.signPendingToken(
      user,
      stored.id,
    );
    this.authCookieService.setPendingCookie(res, pendingToken);
  }

  /**
   * Claims the pending credential, applies the factor change, and inserts the
   * MFA_VERIFIED refresh row in one transaction. A failure rolls all of it
   * back, so a code or TOTP step is not consumed without a session.
   */
  async completeVerifiedSession(
    user: AuthUser,
    pendingSessionId: string | undefined,
    res: Response,
    apply?: (tx: Prisma.TransactionClient) => Promise<void>,
    onVerified?: (
      tx: Prisma.TransactionClient,
      sessionId: string,
    ) => Promise<void>,
    previousRefreshToken?: string,
  ): Promise<string> {
    if (!pendingSessionId) {
      throw new UnauthorizedException('MFA verification is required');
    }

    const refreshToken = generateRefreshToken();
    const stored = await this.prisma.$transaction(async (tx) => {
      const revoked = await tx.refreshToken.updateMany({
        where: {
          id: pendingSessionId,
          userId: user.id,
          assurance: SessionAssurance.MFA_PENDING,
          revokedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { revokedAt: new Date() },
      });
      if (revoked.count !== 1) {
        throw new UnauthorizedException('MFA verification is required');
      }
      if (apply) await apply(tx);
      const created = await tx.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash: hashRefreshToken(refreshToken),
          assurance: SessionAssurance.MFA_VERIFIED,
          expiresAt: this.authCookieService.getRefreshTokenExpiry(),
        },
      });
      if (onVerified) await onVerified(tx, created.id);
      if (previousRefreshToken) {
        await tx.refreshToken.updateMany({
          where: {
            userId: user.id,
            tokenHash: hashRefreshToken(previousRefreshToken),
            assurance: SessionAssurance.PASSWORD,
            revokedAt: null,
          },
          data: {
            revokedAt: new Date(),
            replacedBySessionId: created.id,
          },
        });
      }
      return created;
    });

    const accessToken = this.authCookieService.signAccessToken(user, stored.id);
    this.authCookieService.clearAuthCookies(res);
    this.authCookieService.setAuthCookies(res, accessToken, refreshToken);
    return stored.id;
  }

  refreshAccess(user: AuthUser, res: Response, sessionId?: string) {
    const accessToken = this.authCookieService.signAccessToken(user, sessionId);
    this.authCookieService.setAccessCookie(res, accessToken);
  }

  async refresh(refreshToken: string | undefined, res: Response) {
    if (!refreshToken) {
      throw new UnauthorizedException();
    }

    const tokenHash = hashRefreshToken(refreshToken);
    const storedToken = await this.prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: {
            memberships: {
              select: {
                id: true,
                organizationId: true,
                role: true,
                suspended: true,
                activeClientId: true,
              },
            },
          },
        },
      },
    });

    if (!storedToken) {
      throw new UnauthorizedException();
    }

    if (storedToken.revokedAt) {
      if (storedToken.replacedBySessionId) {
        throw new UnauthorizedException('MFA verification is required');
      }
      await this.revokeAllUserRefreshTokens(storedToken.userId);
      this.authCookieService.clearAuthCookies(res);
      throw new UnauthorizedException('Refresh token reuse detected');
    }

    if (storedToken.expiresAt < new Date()) {
      await this.prisma.refreshToken.update({
        where: { id: storedToken.id },
        data: { revokedAt: new Date() },
      });
      this.authCookieService.clearAuthCookies(res);
      throw new UnauthorizedException('Refresh token expired');
    }

    const requirement = await this.mfaPolicy.evaluate(storedToken.userId);
    const decision = decideRefreshAssurance(
      storedToken.assurance,
      requirement.requiresMfa,
    );
    if (decision.action === 'revoke') {
      const revoked = await this.prisma.refreshToken.updateMany({
        where: {
          id: storedToken.id,
          revokedAt: null,
          replacedBySessionId: null,
        },
        data: { revokedAt: new Date() },
      });
      if (revoked.count !== 1) {
        const again = await this.prisma.refreshToken.findUnique({
          where: { id: storedToken.id },
          select: { replacedBySessionId: true, revokedAt: true },
        });
        if (again?.replacedBySessionId) {
          throw new UnauthorizedException('MFA verification is required');
        }
        if (again?.revokedAt) {
          await this.revokeAllUserRefreshTokens(storedToken.userId);
          this.authCookieService.clearAuthCookies(res);
          throw new UnauthorizedException('Refresh token reuse detected');
        }
      }
      this.authCookieService.clearAuthCookies(res);
      throw new UnauthorizedException('MFA verification is required');
    }
    if (decision.action === 'reject') {
      throw new UnauthorizedException('MFA verification is required');
    }

    this.refreshAccess(storedToken.user, res, storedToken.id);
    return { ok: true };
  }

  async logout(
    refreshToken: string | undefined,
    res: Response,
    pendingToken?: string,
  ) {
    if (refreshToken) {
      const tokenHash = hashRefreshToken(refreshToken);
      const stored = await this.prisma.refreshToken.findUnique({
        where: { tokenHash },
        select: { userId: true, replacedBySessionId: true },
      });
      await this.prisma.refreshToken.updateMany({
        where: { tokenHash, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      if (stored?.replacedBySessionId) {
        await this.prisma.refreshToken.updateMany({
          where: {
            id: stored.replacedBySessionId,
            userId: stored.userId,
            assurance: SessionAssurance.MFA_PENDING,
            revokedAt: null,
          },
          data: { revokedAt: new Date() },
        });
      }
    }
    await this.revokePendingCredential(pendingToken);

    this.authCookieService.clearAuthCookies(res);
    return { ok: true };
  }

  /**
   * Revokes the pending refresh row named by the pending credential. Cookie
   * deletion alone leaves a copied credential usable until it expires.
   */
  private async revokePendingCredential(pendingToken: string | undefined) {
    if (!pendingToken) return;

    let userId: string | undefined;
    let sessionId: string | undefined;
    try {
      const payload = this.authCookieService.readToken(pendingToken);
      if (payload.purpose !== MFA_PENDING_PURPOSE) return;
      userId = payload.sub;
      sessionId = payload.sessionId;
    } catch {
      return;
    }
    if (!userId || !sessionId) return;

    await this.prisma.refreshToken.updateMany({
      where: {
        id: sessionId,
        userId,
        assurance: SessionAssurance.MFA_PENDING,
        revokedAt: null,
      },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAllUserRefreshTokens(userId: string) {
    await this.prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private async verifiedSessionIsLive(user: AuthUser): Promise<boolean> {
    if (!user.sessionId) return false;
    const session = await this.prisma.refreshToken.findUnique({
      where: { id: user.sessionId },
      select: {
        userId: true,
        assurance: true,
        revokedAt: true,
        expiresAt: true,
      },
    });
    return (
      session !== null &&
      session.userId === user.id &&
      session.revokedAt === null &&
      session.expiresAt > new Date() &&
      session.assurance === SessionAssurance.MFA_VERIFIED
    );
  }
}

function sameTokenHash(stored: string, presented: string): boolean {
  const left = Buffer.from(stored);
  const right = Buffer.from(presented);
  if (left.length === 0 || left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
