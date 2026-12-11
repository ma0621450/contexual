import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { MembershipRole } from '@contexual/database';
import type { Response } from 'express';
import type { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { ActiveOrg } from '../common/decorators/active-org.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { RolesGuard } from '../common/guards/roles.guard';
import { ClientBrandService } from './client-brand.service';
import { ClientModelPolicyService } from './client-model-policy.service';
import { ClientUsageService } from './client-usage.service';
import { ClientsService } from './clients.service';
import {
  AssignClientDto,
  CreateClientDto,
  ListClientsQueryDto,
  SetActiveClientDto,
  UpdateBrandDto,
  UpdateBudgetDto,
  UpdateClientDto,
  UpdateModelPolicyDto,
  UsageRangeDto,
} from './dto/clients.dto';
import { ClientBudgetService } from './client-budget.service';

type Uploaded = {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
};

@Controller('clients')
@UseGuards(JwtAuthGuard)
export class ClientsController {
  constructor(
    private readonly clients: ClientsService,
    private readonly brand: ClientBrandService,
    private readonly models: ClientModelPolicyService,
    private readonly budgets: ClientBudgetService,
    private readonly usage: ClientUsageService,
  ) {}

  @Get()
  list(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Query() query: ListClientsQueryDto,
  ) {
    return this.clients.list(organizationId, user, query);
  }

  @Post()
  @UseGuards(RolesGuard)
  @Roles(MembershipRole.ADMIN)
  create(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateClientDto,
  ) {
    return this.clients.create(organizationId, user, dto);
  }

  @Post('active')
  @HttpCode(200)
  setActive(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: SetActiveClientDto,
  ) {
    return this.clients.setActive(organizationId, user, dto.clientId);
  }

  @Get(':id')
  get(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.clients.get(organizationId, user, id);
  }

  @Patch(':id')
  update(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateClientDto,
  ) {
    return this.clients.update(organizationId, user, id, dto);
  }

  @Post(':id/archive')
  @HttpCode(200)
  archive(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.clients.archive(organizationId, user, id);
  }

  @Post(':id/restore')
  @HttpCode(200)
  restore(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.clients.restore(organizationId, user, id);
  }

  @Post(':id/assignments')
  assign(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: AssignClientDto,
  ) {
    return this.clients.assign(organizationId, user, id, dto);
  }

  @Delete(':id/assignments/:userId')
  unassign(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Param('userId') userId: string,
  ) {
    return this.clients.unassign(organizationId, user, id, userId);
  }

  @Get(':id/brand')
  brandGet(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.brand.get(organizationId, user, id);
  }

  @Put(':id/brand')
  brandPut(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateBrandDto,
  ) {
    return this.brand.update(organizationId, user, id, dto);
  }

  @Post(':id/assets')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 25_000_000 } }))
  addAsset(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @UploadedFile() file?: Uploaded,
    @Body('kind') kind?: string,
  ) {
    if (!file) throw new BadRequestException('Choose a file');
    return this.brand.addAsset(
      organizationId,
      user,
      id,
      kind === 'LOGO' || kind === 'GUIDELINE' || kind === 'OTHER' ? kind : 'REFERENCE',
      file,
    );
  }

  @Get(':id/model-policy')
  modelGet(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.models.get(organizationId, user, id);
  }

  @Put(':id/model-policy')
  modelPut(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateModelPolicyDto,
  ) {
    return this.models.update(organizationId, user, id, dto);
  }

  @Get(':id/budget')
  budgetGet(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
  ) {
    return this.budgets.get(organizationId, user, id);
  }

  @Put(':id/budget')
  budgetPut(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() dto: UpdateBudgetDto,
  ) {
    return this.budgets.update(organizationId, user, id, dto);
  }

  @Get(':id/usage')
  usageGet(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query() query: UsageRangeDto,
  ) {
    return this.usage.clientReport(organizationId, user, id, query);
  }

  @Get(':id/usage.csv')
  async usageCsv(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Query() query: UsageRangeDto,
    @Res() res: Response,
  ) {
    const result = await this.usage.exportClient(organizationId, user, id, query);
    if (result.mode === 'job') {
      res.status(202).json(result.job);
      return;
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send(result.csv);
  }
}

@Controller('organizations')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(MembershipRole.ADMIN)
export class ClientUsageController {
  constructor(private readonly usage: ClientUsageService) {}

  @Get('client-usage')
  report(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Query() query: UsageRangeDto,
  ) {
    return this.usage.organizationReport(organizationId, user, query);
  }

  @Get('client-usage.csv')
  async csv(
    @ActiveOrg() organizationId: string,
    @CurrentUser() user: AuthUser,
    @Query() query: UsageRangeDto,
    @Res() res: Response,
  ) {
    const result = await this.usage.exportOrganization(organizationId, user, query);
    if (result.mode === 'job') {
      res.status(202).json(result.job);
      return;
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send(result.csv);
  }
}
