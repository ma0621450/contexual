import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { Response } from 'express';
import { CustomerMfaService } from '../customer-mfa/customer-mfa.service';
import { SessionsService } from '../sessions/sessions.service';
import { AuthCookieService } from './auth-cookie.service';
import type { AuthUser } from './auth.types';

@Injectable()
export class CustomerMfaChallengeService {
  constructor(
    private readonly customerMfa: CustomerMfaService,
    private readonly sessions: SessionsService,
    private readonly authCookies: AuthCookieService,
  ) {}

  enroll(user: AuthUser) {
    return this.customerMfa.beginEnrollment(user.id);
  }

  cancel(user: AuthUser, res: Response) {
    return this.sessions.cancelOptionalEnrollment(user, res);
  }

  async confirm(
    user: AuthUser,
    code: string,
    ip: string,
    res: Response,
    previousRefreshToken?: string,
  ) {
    await this.customerMfa.reserveTotpAttempt(user.id, ip);
    const issued: { codes: string[] } = { codes: [] };
    await this.sessions.completeVerifiedSession(
      user,
      user.sessionId,
      res,
      async (tx) => {
        issued.codes = await this.customerMfa.commitEnrollment(
          tx,
          user.id,
          code,
        );
      },
      async (tx, sessionId) => {
        await this.customerMfa.storeRecoveryReveal(
          tx,
          user.id,
          sessionId,
          issued.codes,
        );
      },
      previousRefreshToken,
    );
    await this.customerMfa.clearTotpFailures(user.id);
    await this.customerMfa.recordAction(user.id, 'customer.mfa_confirmed', {
      recoveryCodesIssued: issued.codes.length,
    });
    return {
      recoveryCodes: issued.codes,
      redirectTo: this.authCookies.getPostAuthRedirect(user),
      user: this.identity(user),
    };
  }

  async verify(
    user: AuthUser,
    code: string,
    ip: string,
    res: Response,
    previousRefreshToken?: string,
  ) {
    await this.customerMfa.reserveTotpAttempt(user.id, ip);
    await this.sessions.completeVerifiedSession(
      user,
      user.sessionId,
      res,
      async (tx) => {
        const accepted = await this.customerMfa.commitTotp(tx, user.id, code);
        if (!accepted) {
          throw new UnauthorizedException('Invalid authentication code');
        }
      },
      undefined,
      previousRefreshToken,
    );
    await this.customerMfa.clearTotpFailures(user.id);
    return {
      redirectTo: this.authCookies.getPostAuthRedirect(user),
      user: this.identity(user),
    };
  }

  async verifyRecovery(
    user: AuthUser,
    code: string,
    ip: string,
    res: Response,
    previousRefreshToken?: string,
  ) {
    await this.customerMfa.reserveRecoveryAttempt(user.id, ip);
    await this.sessions.completeVerifiedSession(
      user,
      user.sessionId,
      res,
      async (tx) => {
        const accepted = await this.customerMfa.commitRecoveryCode(
          tx,
          user.id,
          code,
        );
        if (!accepted) {
          throw new UnauthorizedException('Invalid recovery code');
        }
      },
      undefined,
      previousRefreshToken,
    );
    await this.customerMfa.clearRecoveryFailures(user.id);
    await this.customerMfa.recordAction(
      user.id,
      'customer.mfa_recovery_code_used',
    );
    return {
      redirectTo: this.authCookies.getPostAuthRedirect(user),
      user: this.identity(user),
    };
  }

  private identity(user: AuthUser) {
    return { id: user.id, email: user.email, name: user.name };
  }
}
