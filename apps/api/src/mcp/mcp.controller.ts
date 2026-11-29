import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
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
import { CreateMcpServerDto, UpdateMcpServerDto } from './dto/mcp.dto';
import { McpService } from './mcp.service';

@Controller('organizations/mcp-servers')
@UseGuards(JwtAuthGuard, RolesGuard)
export class McpController {
  constructor(private readonly mcpService: McpService) {}

  @Get()
  list(@ActiveOrg() organizationId: string) {
    return this.mcpService.list(organizationId);
  }

  @Post()
  @Roles(MembershipRole.ADMIN)
  @HttpCode(200)
  create(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateMcpServerDto,
  ) {
    return this.mcpService.create(organizationId, user.id, dto);
  }

  @Patch(':id')
  @Roles(MembershipRole.ADMIN)
  @HttpCode(200)
  update(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateMcpServerDto,
  ) {
    return this.mcpService.update(organizationId, user.id, id, dto);
  }

  @Post(':id/test')
  @Roles(MembershipRole.ADMIN)
  @HttpCode(200)
  test(@ActiveOrg() organizationId: string, @Param('id') id: string) {
    return this.mcpService.testConnection(organizationId, id);
  }

  @Delete(':id')
  @Roles(MembershipRole.ADMIN)
  @HttpCode(200)
  remove(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.mcpService.remove(organizationId, user.id, id);
  }
}
