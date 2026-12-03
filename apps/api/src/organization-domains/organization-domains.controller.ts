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
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { MembershipRole } from '@contexual/database';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { clientIp } from '../config/trust-proxy';
import { ActiveOrg } from '../common/decorators/active-org.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { DomainJoinRequestsService } from './domain-join-requests.service';
import {
  AddOrganizationDomainDto,
  ListDomainJoinRequestsQueryDto,
  RejectDomainJoinRequestDto,
  SetDomainJoinEnabledDto,
} from './dto/organization-domains.dto';
import { OrganizationDomainsService } from './organization-domains.service';

@Controller('organizations')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(MembershipRole.ADMIN)
export class OrganizationDomainsController {
  constructor(
    private readonly domains: OrganizationDomainsService,
    private readonly requests: DomainJoinRequestsService,
  ) {}

  @Get('domains')
  list(@ActiveOrg() organizationId: string) {
    return this.domains.list(organizationId);
  }

  @Post('domains')
  add(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: AddOrganizationDomainDto,
  ) {
    return this.domains.add(organizationId, user.id, dto.domain);
  }

  @Post('domains/:id/verify')
  @HttpCode(200)
  verify(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') domainId: string,
    @Req() req: Request,
  ) {
    return this.domains.verify(
      organizationId,
      user.id,
      domainId,
      clientIp(req),
    );
  }

  @Post('domains/:id/recheck')
  @HttpCode(200)
  recheck(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') domainId: string,
  ) {
    return this.domains.recheck(organizationId, user.id, domainId);
  }

  @Post('domains/:id/regenerate')
  @HttpCode(200)
  regenerate(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') domainId: string,
  ) {
    return this.domains.regenerate(organizationId, user.id, domainId);
  }

  @Patch('domains/:id')
  setJoinEnabled(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') domainId: string,
    @Body() dto: SetDomainJoinEnabledDto,
  ) {
    return this.domains.setJoinEnabled(
      organizationId,
      user.id,
      domainId,
      dto.joinEnabled,
    );
  }

  @Delete('domains/:id')
  @HttpCode(200)
  remove(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') domainId: string,
  ) {
    return this.domains.remove(organizationId, user.id, domainId);
  }

  @Get('domain-join-requests')
  listRequests(
    @ActiveOrg() organizationId: string,
    @Query() query: ListDomainJoinRequestsQueryDto,
  ) {
    return this.requests.list(organizationId, query.status);
  }

  @Post('domain-join-requests/:id/approve')
  @HttpCode(200)
  approve(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') requestId: string,
  ) {
    return this.requests.approve(organizationId, user.id, requestId);
  }

  @Post('domain-join-requests/:id/reject')
  @HttpCode(200)
  reject(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') requestId: string,
    @Body() dto: RejectDomainJoinRequestDto,
  ) {
    return this.requests.reject(organizationId, user.id, requestId, dto.note);
  }
}
