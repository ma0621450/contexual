import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { MembershipRole } from '@contexual/database';
import type { Request, Response } from 'express';
import { clientIp } from '../config/trust-proxy';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { CustomerMfaAccountService } from './customer-mfa-account.service';
import { GoogleAuthService } from './google-auth.service';
import { CurrentUser } from './decorators/current-user.decorator';
import {
  AdminMfaResetDto,
  ChoosePasswordDto,
  MfaReauthDto,
} from './dto/auth.dto';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import {
  MFA_GOOGLE_PROOF_COOKIE,
  PASSWORD_SETUP_PROOF_COOKIE,
  type AuthUser,
} from './auth.types';

@Controller('auth/mfa')
@UseGuards(JwtAuthGuard, RolesGuard)
export class CustomerMfaAccountController {
  constructor(
    private readonly account: CustomerMfaAccountService,
    private readonly googleAuth: GoogleAuthService,
  ) {}

  @Get('account/google')
  beginGoogleReauth(@CurrentUser() user: AuthUser, @Res() res: Response) {
    return this.googleAuth.beginMfaReauth(user, res);
  }

  @Get('account/google-password')
  beginPasswordSetup(@CurrentUser() user: AuthUser, @Res() res: Response) {
    return this.googleAuth.beginPasswordSetup(user, res);
  }

  @Post('account/choose-password')
  @HttpCode(200)
  choosePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChoosePasswordDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.account.choosePassword(
      user,
      dto,
      clientIp(req),
      res,
      this.cookie(req, PASSWORD_SETUP_PROOF_COOKIE),
    );
  }

  @Get('account/recovery-reveal')
  revealRecoveryCodes(@CurrentUser() user: AuthUser) {
    return this.account.revealRecoveryCodes(user);
  }

  @Post('account/disable')
  @HttpCode(200)
  disable(
    @CurrentUser() user: AuthUser,
    @Body() dto: MfaReauthDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.account.disable(
      user,
      dto,
      clientIp(req),
      res,
      this.cookie(req, MFA_GOOGLE_PROOF_COOKIE),
    );
  }

  @Post('account/recovery-codes')
  @HttpCode(200)
  replaceRecoveryCodes(
    @CurrentUser() user: AuthUser,
    @Body() dto: MfaReauthDto,
    @Req() req: Request,
  ) {
    return this.account.replaceRecoveryCodes(
      user,
      dto,
      clientIp(req),
      this.cookie(req, MFA_GOOGLE_PROOF_COOKIE),
    );
  }

  @Post('account/admin-reset')
  @Roles(MembershipRole.ADMIN)
  @HttpCode(200)
  resetMember(@CurrentUser() user: AuthUser, @Body() dto: AdminMfaResetDto) {
    return this.account.resetMember(user, dto.email, dto.currentPassword);
  }

  private cookie(req: Request, name: string): string | undefined {
    const cookies: unknown = req.cookies;
    if (!cookies || typeof cookies !== 'object') return undefined;
    const value = (cookies as Record<string, unknown>)[name];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  }
}
