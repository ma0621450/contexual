import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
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
import {
  ConnectGoogleDriveDto,
  UpdateConnectorFoldersDto,
} from './dto/connectors.dto';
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

  @Post('google-drive/connect')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @HttpCode(200)
  connectGoogleDrive(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: ConnectGoogleDriveDto,
  ) {
    return this.connectors.startGoogleConnect(
      organizationId,
      user,
      dto.scope,
    );
  }

  /** Google redirects here; no JWT — state carries org/user. */
  @Get('google-drive/callback')
  async googleDriveCallback(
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

  @Get(':id/folders')
  @UseGuards(JwtAuthGuard, RolesGuard)
  listFolders(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.connectors.listFolders(organizationId, user, id);
  }

  @Patch(':id/folders')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @HttpCode(200)
  updateFolders(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateConnectorFoldersDto,
  ) {
    return this.connectors.updateFolders(
      organizationId,
      user,
      id,
      dto.folders,
    );
  }

  @Post(':id/sync')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @HttpCode(200)
  sync(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.connectors.enqueueSync(organizationId, user, id);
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
}