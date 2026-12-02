import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { UsersService } from '../../users/users.service';
import { AuthCookieService } from '../auth-cookie.service';
import {
  ACCESS_TOKEN_COOKIE,
  MFA_PENDING_PURPOSE,
  type AuthUser,
} from '../auth.types';

/**
 * Identifies the caller from the access token without applying MFA policy.
 * The only route that uses it turns a still-valid password session into the
 * existing MFA challenge. It does not accept a user id or session id from
 * the request body.
 */
@Injectable()
export class SessionStepUpGuard implements CanActivate {
  constructor(
    private readonly authCookieService: AuthCookieService,
    private readonly usersService: UsersService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthUser }>();
    const rawToken: unknown = request.cookies?.[ACCESS_TOKEN_COOKIE];
    if (typeof rawToken !== 'string' || rawToken.length === 0) {
      throw new UnauthorizedException();
    }

    let payload: ReturnType<AuthCookieService['readToken']>;
    try {
      payload = this.authCookieService.readToken(rawToken);
    } catch {
      throw new UnauthorizedException();
    }

    if (payload.purpose === MFA_PENDING_PURPOSE || !payload.sessionId) {
      throw new UnauthorizedException();
    }
    if (payload.impersonation) {
      throw new ForbiddenException({
        code: 'impersonation_forbidden',
        message: 'Impersonation cannot start a customer MFA challenge',
      });
    }

    const user = await this.usersService.findByIdWithMemberships(payload.sub);
    if (!user || user.sessionVersion !== payload.sessionVersion) {
      throw new UnauthorizedException();
    }

    request.user = { ...user, sessionId: payload.sessionId };
    return true;
  }
}
