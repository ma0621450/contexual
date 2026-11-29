import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { MembershipRole } from '@contexual/database';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { ActiveOrg } from '../common/decorators/active-org.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { RequestOrganizationDeletionDto } from './dto/organization-data.dto';
import { OrganizationDataService } from './organization-data.service';
import { OrganizationExportService } from './organization-export.service';

@Controller('organizations')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(MembershipRole.ADMIN)
export class OrganizationDataController {
  constructor(
    private readonly organizationData: OrganizationDataService,
    private readonly exports: OrganizationExportService,
  ) {}

  @Post('export')
  requestExport(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationData.requestExport(organizationId, user.id);
  }

  @Get('export/:jobId/download')
  async downloadExport(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('jobId') jobId: string,
    @Res() response: Response,
  ) {
    const download = await this.exports.openDownload(
      organizationId,
      user.id,
      jobId,
    );
    for (const [name, value] of Object.entries(download.headers)) {
      response.setHeader(name, value);
    }
    download.stream.on('error', () => {
      if (!response.headersSent) {
        response.status(404).end();
        return;
      }
      response.destroy();
    });
    download.stream.pipe(response);
  }

  @Get('export')
  getExport(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationData.getExport(organizationId, user.id);
  }

  @Post('deletion')
  requestDeletion(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: RequestOrganizationDeletionDto,
  ) {
    return this.organizationData.requestDeletion(
      organizationId,
      user.id,
      dto.slug,
      dto.currentPassword,
    );
  }

  @Get('deletion')
  getDeletion(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationData.getDeletion(organizationId, user.id);
  }

  @Post('deletion/cancel')
  @HttpCode(200)
  cancelDeletion(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.organizationData.cancelDeletion(organizationId, user.id);
  }
}
