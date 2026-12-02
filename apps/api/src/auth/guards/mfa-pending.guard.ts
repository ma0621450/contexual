import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { SessionAssurance } from '@contexual/database';
import type { Request } from 'express';
import { PrismaService } from '../../database/prisma.service';
import { UsersService } from '../../users/users.service';
import { AuthCookieService } from '../auth-cookie.service';
import {
  MFA_PENDING_COOKIE,
  MFA_PENDING_PURPOSE,
  type AuthUser,
} from '../auth.types';

@Injectable()
export class MfaPendingGuard implements CanActivate {
  constructor(
    private readonly authCookieService: AuthCookieService,
    private readonly usersService: UsersService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthUser }>();
    const rawToken: unknown = request.cookies?.[MFA_PENDING_COOKIE];
    if (typeof rawToken !== 'string' || rawToken.length === 0) {
      throw new UnauthorizedException();
    }

    let payload: ReturnType<AuthCookieService['readToken']>;
    try {
      payload = this.authCookieService.readToken(rawToken);
    } catch {
      throw new UnauthorizedException();
    }

    if (
      payload.purpose !== MFA_PENDING_PURPOSE ||
      !payload.sessionId ||
      !payload.sub
    ) {
      throw new UnauthorizedException();
    }

    const user = await this.usersService.findByIdWithMemberships(payload.sub);
    if (!user || user.sessionVersion !== payload.sessionVersion) {
      throw new UnauthorizedException();
    }

    const session = await this.prisma.refreshToken.findUnique({
      where: { id: payload.sessionId },
      select: {
        userId: true,
        assurance: true,
        revokedAt: true,
        expiresAt: true,
      },
    });
    if (
      !session ||
      session.userId !== user.id ||
      session.assurance !== SessionAssurance.MFA_PENDING ||
      session.revokedAt !== null ||
      session.expiresAt < new Date()
    ) {
      throw new UnauthorizedException();
    }

    request.user = { ...user, sessionId: payload.sessionId };
    return true;
  }
}
