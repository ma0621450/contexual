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
import { SessionsService } from '../sessions/sessions.service';
import { CurrentUser } from './decorators/current-user.decorator';
import { MfaStepUpDto } from './dto/auth.dto';
import { SessionStepUpGuard } from './guards/session-step-up.guard';
import { REFRESH_TOKEN_COOKIE, type AuthUser } from './auth.types';

@Controller('auth/mfa')
export class CustomerMfaStepUpController {
  constructor(private readonly sessions: SessionsService) {}

  @Post('step-up')
  @HttpCode(200)
  @UseGuards(SessionStepUpGuard)
  stepUp(
    @CurrentUser() user: AuthUser,
    @Body() body: MfaStepUpDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const refresh: unknown = req.cookies?.[REFRESH_TOKEN_COOKIE];
    return this.sessions.beginMfaChallenge(
      user,
      typeof refresh === 'string' ? refresh : undefined,
      res,
      { enroll: body?.enroll === true },
    );
  }
}
