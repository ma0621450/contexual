import {
  Controller,
  Get,
  Headers,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { MembershipRole } from '@contexual/database';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { ActiveOrg } from '../common/decorators/active-org.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { OrganizationMfaPolicyService } from './organization-mfa-policy.service';

@Controller('organizations')
@UseGuards(JwtAuthGuard, RolesGuard)
export class OrganizationMfaController {
  constructor(private readonly policy: OrganizationMfaPolicyService) {}

  @Get('mfa-enforcement')
  @Roles(MembershipRole.ADMIN)
  read(@CurrentUser() user: AuthUser, @ActiveOrg() organizationId: string) {
    return this.policy.read(user, organizationId);
  }

  @Post('mfa-enforcement/enable')
  @Roles(MembershipRole.ADMIN)
  @HttpCode(200)
  enable(
    @CurrentUser() user: AuthUser,
    @ActiveOrg() organizationId: string,
    @Headers('x-request-id') requestId?: string | string[],
  ) {
    return this.policy.enable(user, organizationId, oneHeader(requestId));
  }

  @Post('mfa-enforcement/disable')
  @Roles(MembershipRole.ADMIN)
  @HttpCode(200)
  disable(
    @CurrentUser() user: AuthUser,
    @ActiveOrg() organizationId: string,
    @Headers('x-request-id') requestId?: string | string[],
  ) {
    return this.policy.disable(user, organizationId, oneHeader(requestId));
  }
}

function oneHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}
