import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ActiveOrg } from '../common/decorators/active-org.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { ConnectorsService } from './connectors.service';
import { ConnectGooglePluginsDto } from './dto/connectors.dto';
import { ConnectorOAuthService } from './oauth.service';

@Controller('connectors')
export class ConnectorsController {
  constructor(
    private readonly connectors: ConnectorsService,
    private readonly oauth: ConnectorOAuthService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  list(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.connectors.list(organizationId, user);
  }

  @Post('google/connect')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @HttpCode(200)
  connectGoogle(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: ConnectGooglePluginsDto,
  ) {
    return this.connectors.startGoogleConnect(
      organizationId,
      user,
      dto.plugins,
    );
  }

  @Get('google/callback')
  async googleCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    return this.handleGoogleOAuthRedirect(code, state, error, res);
  }

  /** Keep old redirect URI working until Google Console is updated. */
  @Get('google-drive/callback')
  async googleDriveCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    return this.handleGoogleOAuthRedirect(code, state, error, res);
  }

  @Post('github/connect')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @HttpCode(200)
  connectGithub(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.connectors.startGithubConnect(organizationId, user);
  }

  @Get('github/callback')
  async githubCallback(
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Res() res: Response,
  ) {
    if (error) {
      const target = `${this.oauth.getWebConnectorsUrl()}?error=${encodeURIComponent(error)}`;
      return res.redirect(target);
    }
    try {
      const result = await this.connectors.handleGithubCallback(code, state);
      return res.redirect(result.redirectTo);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'GitHub OAuth failed';
      const target = `${this.oauth.getWebConnectorsUrl()}?error=${encodeURIComponent(message)}`;
      return res.redirect(target);
    }
  }

  @Delete(':id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @HttpCode(200)
  disconnect(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.connectors.disconnect(organizationId, user, id);
  }

  private async handleGoogleOAuthRedirect(
    code: string | undefined,
    state: string | undefined,
    error: string | undefined,
    res: Response,
  ) {
    if (error) {
      const target = `${this.oauth.getWebConnectorsUrl()}?error=${encodeURIComponent(error)}`;
      return res.redirect(target);
    }
    try {
      const result = await this.connectors.handleGoogleCallback(code, state);
      return res.redirect(result.redirectTo);
    } catch (err) {
      const message =
        err instanceof Error ? err.message.slice(0, 120) : 'oauth_failed';
      return res.redirect(
        `${this.oauth.getWebConnectorsUrl()}?error=${encodeURIComponent(message)}`,
      );
    }
  }
}
