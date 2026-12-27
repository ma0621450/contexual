import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ActiveOrg } from '../common/decorators/active-org.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import { RATE_LIMITS } from '../rate-limit/rate-limit.policies';
import { ConnectorActionRunner } from './connector-action.runner';
import { ConnectorSupervisionService } from './connector-supervision.service';
import { UpdateConnectorPreferenceDto } from './dto/supervision.dto';

@Controller('connector-actions')
@UseGuards(JwtAuthGuard, RolesGuard)
export class ConnectorSupervisionController {
  constructor(
    private readonly supervision: ConnectorSupervisionService,
    private readonly runner: ConnectorActionRunner,
    private readonly rateLimit: RateLimitService,
  ) {}

  @Get('pending')
  listPending(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.supervision.listPending(organizationId, user.id).then((rows) => ({
      requests: rows.map(serializeRequest),
    }));
  }

  @Get('recent')
  listRecent(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.supervision.listRecent(organizationId, user.id).then((rows) => ({
      requests: rows.map(serializeRequest),
    }));
  }

  @Get('activity')
  listActivity(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.supervision.listActivity(organizationId, user.id).then((rows) => ({
      events: rows.map((row) => ({
        id: row.id,
        provider: row.provider,
        toolName: row.toolName,
        risk: row.risk,
        outcome: row.outcome,
        requestId: row.requestId,
        createdAt: row.createdAt.toISOString(),
        details: row.details,
      })),
    }));
  }

  @Get('preferences')
  getPreferences(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.supervision.getPreference(organizationId, user.id);
  }

  @Patch('preferences')
  updatePreferences(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateConnectorPreferenceDto,
  ) {
    return this.supervision.setPreference(
      organizationId,
      user,
      dto.lowRiskMode,
    );
  }

  @Post(':id/approve')
  @HttpCode(200)
  async approve(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    await this.rateLimit.consume(RATE_LIMITS.connectorActionDecide, user.id);
    return this.runner.approveAndExecute(organizationId, user, id);
  }

  @Post(':id/reject')
  @HttpCode(200)
  async reject(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    await this.rateLimit.consume(RATE_LIMITS.connectorActionDecide, user.id);
    return this.supervision.reject(organizationId, user, id);
  }
}

function serializeRequest(row: {
  id: string;
  toolName: string;
  title: string;
  summary: string;
  consequences: string;
  risk: string;
  status: string;
  provider: string | null;
  expiresAt: Date;
  decidedAt: Date | null;
  executedAt: Date | null;
  resultSummary: string | null;
  errorMessage: string | null;
  createdAt: Date;
}) {
  return {
    id: row.id,
    toolName: row.toolName,
    title: row.title,
    summary: row.summary,
    consequences: row.consequences,
    risk: row.risk,
    status: row.status,
    provider: row.provider,
    expiresAt: row.expiresAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    executedAt: row.executedAt?.toISOString() ?? null,
    resultSummary: row.resultSummary,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
  };
}
