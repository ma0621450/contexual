import {
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  Get,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthUser } from '../auth/auth.types';
import { DomainJoinRequestsService } from './domain-join-requests.service';
import { CreateDomainJoinRequestDto } from './dto/organization-domains.dto';

@Controller('onboarding')
@UseGuards(JwtAuthGuard)
export class DomainJoinController {
  constructor(private readonly requests: DomainJoinRequestsService) {}

  @Get('domain-eligibility')
  eligibility(@CurrentUser() user: AuthUser) {
    return this.requests.eligibility(user);
  }

  @Post('domain-join-requests')
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateDomainJoinRequestDto,
  ) {
    return this.requests.create(user, dto.organizationId);
  }

  @Post('domain-join-requests/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() user: AuthUser, @Param('id') requestId: string) {
    return this.requests.cancel(user, requestId);
  }
}
