import { BadRequestException, Injectable } from '@nestjs/common';
import { ClientBudgetEnforcement } from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { getActiveMembership } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { ClientAccessService } from './client-access.service';

@Injectable()
export class ClientBudgetService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ClientAccessService,
    private readonly audit: AuditService,
  ) {}

  async get(organizationId: string, user: AuthUser, clientId: string) {
    await this.require(organizationId, user, clientId, 'view');
    const [budget, notices] = await this.prisma.withTenant(organizationId, (tx) =>
      Promise.all([
        tx.clientBudget.findUnique({ where: { clientId } }),
        tx.clientBudgetNotice.findMany({
          where: { organizationId, clientId },
          orderBy: { createdAt: 'desc' },
          take: 12,
          select: {
            thresholdPercent: true,
            periodStartedAt: true,
            status: true,
            createdAt: true,
          },
        }),
      ]),
    );
    return { budget, notices, currency: 'USD', costBasis: 'catalog_estimate' as const };
  }

  async update(
    organizationId: string,
    user: AuthUser,
    clientId: string,
    input: {
      monthlyLimitCents?: number | null;
      enforcement?: ClientBudgetEnforcement;
      warningPercentages?: number[];
    },
  ) {
    const context = await this.require(organizationId, user, clientId, 'manage');
    this.access.assertWritable(context);
    if (
      input.monthlyLimitCents != null &&
      (!Number.isInteger(input.monthlyLimitCents) || input.monthlyLimitCents < 0)
    ) {
      throw new BadRequestException('Budget limit must be a whole number of cents');
    }
    const warningPercentages = input.warningPercentages?.filter(
      (value) => Number.isInteger(value) && value > 0 && value <= 100,
    );
    const budget = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientBudget.upsert({
        where: { clientId },
        create: {
          organizationId,
          clientId,
          monthlyLimitCents: input.monthlyLimitCents ?? null,
          enforcement: input.enforcement ?? ClientBudgetEnforcement.OFF,
          ...(warningPercentages ? { warningPercentages } : {}),
        },
        update: {
          ...(input.monthlyLimitCents !== undefined
            ? { monthlyLimitCents: input.monthlyLimitCents }
            : {}),
          ...(input.enforcement ? { enforcement: input.enforcement } : {}),
          ...(warningPercentages ? { warningPercentages } : {}),
        },
      }),
    );
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'client.updated',
      details: { clientId, area: 'budget' },
    });
    return budget;
  }

  private require(
    organizationId: string,
    user: AuthUser,
    clientId: string,
    capability: 'view' | 'manage',
  ) {
    const membership = getActiveMembership(user);
    if (!membership) {
      throw new BadRequestException('No active organization selected');
    }
    return this.access.requireClient(
      organizationId,
      { userId: user.id, orgRole: membership.role },
      clientId,
      capability,
    );
  }
}
