import {
  Body,
  Controller,
  HttpCode,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { clientIp } from '../config/trust-proxy';
import { CustomerMfaChallengeService } from './customer-mfa-challenge.service';
import { CurrentUser } from './decorators/current-user.decorator';
import { MfaCodeDto, MfaRecoveryCodeDto } from './dto/auth.dto';
import { MfaPendingGuard } from './guards/mfa-pending.guard';
import { REFRESH_TOKEN_COOKIE, type AuthUser } from './auth.types';

@Controller('auth/mfa')
@UseGuards(MfaPendingGuard)
export class CustomerMfaController {
  constructor(private readonly challenge: CustomerMfaChallengeService) {}

  @Post('enroll')
  enroll(@CurrentUser() user: AuthUser) {
    return this.challenge.enroll(user);
  }

  @Post('cancel')
  @HttpCode(200)
  cancel(
    @CurrentUser() user: AuthUser,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.challenge.cancel(user, res);
  }

  @Post('confirm')
  @HttpCode(200)
  confirm(
    @CurrentUser() user: AuthUser,
    @Body() dto: MfaCodeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.challenge.confirm(
      user,
      dto.code,
      clientIp(req),
      res,
      this.refreshCookie(req),
    );
  }

  @Post('verify')
  @HttpCode(200)
  verify(
    @CurrentUser() user: AuthUser,
    @Body() dto: MfaCodeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.challenge.verify(
      user,
      dto.code,
      clientIp(req),
      res,
      this.refreshCookie(req),
    );
  }

  @Post('recovery/verify')
  @HttpCode(200)
  verifyRecovery(
    @CurrentUser() user: AuthUser,
    @Body() dto: MfaRecoveryCodeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.challenge.verifyRecovery(
      user,
      dto.code,
      clientIp(req),
      res,
      this.refreshCookie(req),
    );
  }

  private refreshCookie(req: Request): string | undefined {
    const refresh: unknown = req.cookies?.[REFRESH_TOKEN_COOKIE];
    return typeof refresh === 'string' ? refresh : undefined;
  }
}
