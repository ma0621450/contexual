import { randomUUID } from 'crypto';
import { ForbiddenException, Injectable } from '@nestjs/common';
import {
  ClientBudgetEnforcement,
  UsageLogStatus,
  UsageReservationStatus,
  type AiProvider,
  type Prisma,
} from '@contexual/database';
import { ClientBudgetNoticeService } from '../clients/client-budget-notice.service';
import { getUtcMonthStart } from '../common/usage/usage-period';
import { PrismaService } from '../database/prisma.service';
import { getPlanLimits } from '../organizations/plan-limits';
import type { ChatCompletionMessage } from './openai.client';
import { estimateCostCents } from './pricing';

const MAX_RESERVED_OUTPUT_TOKENS = 4096;
const RESERVATION_TTL_MS = 10 * 60 * 1000;

export type SettleInput = {
  reservationId: string;
  organizationId: string;
  userId: string;
  conversationId?: string | null;
  provider: AiProvider;
  model: string;
  promptTokens: number;
  completionTokens: number;
  estimatedCostCents: number;
  status: UsageLogStatus;
};

@Injectable()
export class UsageReservationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notices: ClientBudgetNoticeService,
  ) {}

  async reserve(input: {
    organizationId: string;
    membershipId: string;
    model: string;
    messages: ChatCompletionMessage[];
    clientId?: string | null;
  }) {
    const estimatedPromptTokens = Math.ceil(
      input.messages.reduce((sum, message) => sum + message.content.length, 0) /
        4,
    );
    const reservedTokens = estimatedPromptTokens + MAX_RESERVED_OUTPUT_TOKENS;
    const reservedCostCents = estimateCostCents(
      input.model,
      estimatedPromptTokens,
      MAX_RESERVED_OUTPUT_TOKENS,
    );
    const clientId = input.clientId ?? null;

    return this.prisma.$transaction(async (tx) => {
      await this.setTenant(tx, input.organizationId);
      await this.lockOrganization(tx, input.organizationId);
      await this.lockMembership(tx, input.membershipId);
      if (clientId) await this.lockClientBudget(tx, clientId);

      const now = new Date();
      await tx.usageReservation.updateMany({
        where: {
          organizationId: input.organizationId,
          status: UsageReservationStatus.PENDING,
          expiresAt: { lt: now },
        },
        data: { status: UsageReservationStatus.RELEASED },
      });

      const [organization, membership, organizationPending, memberPending] =
        await Promise.all([
          tx.organization.findUniqueOrThrow({
            where: { id: input.organizationId },
            select: {
              planTier: true,
              monthlySpendLimitCents: true,
              monthlySpendUsedCents: true,
              monthlyTokenLimit: true,
              monthlyTokensUsed: true,
            },
          }),
          tx.membership.findFirstOrThrow({
            where: {
              id: input.membershipId,
              organizationId: input.organizationId,
              suspended: false,
            },
            select: {
              spendLimitCents: true,
              spendUsedCents: true,
              tokenLimit: true,
              tokensUsed: true,
            },
          }),
          this.pendingTotals(tx, { organizationId: input.organizationId }),
          this.pendingTotals(tx, { membershipId: input.membershipId }),
        ]);

      this.assertWithinLimit(
        membership.tokensUsed + memberPending.tokens + reservedTokens,
        membership.tokenLimit,
        'This request would exceed your monthly token limit.',
      );
      this.assertWithinLimit(
        membership.spendUsedCents + memberPending.costCents + reservedCostCents,
        membership.spendLimitCents,
        'This request would exceed your monthly spend limit.',
      );
      this.assertWithinLimit(
        organization.monthlyTokensUsed + organizationPending.tokens + reservedTokens,
        organization.monthlyTokenLimit,
        'This request would exceed the organization token limit.',
      );
      this.assertWithinLimit(
        organization.monthlySpendUsedCents +
          organizationPending.costCents +
          reservedCostCents,
        organization.monthlySpendLimitCents,
        'This request would exceed the organization budget.',
      );

      const planTokenLimit = getPlanLimits(organization.planTier).maxMonthlyTokens;
      if (
        organization.monthlyTokensUsed + organizationPending.tokens + reservedTokens >
        planTokenLimit
      ) {
        throw new ForbiddenException(
          'This request would exceed the plan token allowance.',
        );
      }

      if (clientId) {
        await this.assertClientBudget(tx, clientId, reservedCostCents);
      }

      return tx.usageReservation.create({
        data: {
          organizationId: input.organizationId,
          membershipId: input.membershipId,
          requestId: randomUUID(),
          reservedTokens,
          reservedCostCents,
          clientId,
          expiresAt: new Date(Date.now() + RESERVATION_TTL_MS),
        },
        select: { id: true, requestId: true, clientId: true },
      });
    });
  }

  /**
   * Accounts a reservation at most once. A completed row is not charged again
   * and is not released. The provider call is never inside this transaction.
   */
  async settle(input: SettleInput) {
    const settled = await this.prisma.$transaction(async (tx) => {
      await this.setTenant(tx, input.organizationId);
      const reservation = await tx.usageReservation.findUnique({
        where: { id: input.reservationId },
        select: {
          id: true,
          organizationId: true,
          membershipId: true,
          clientId: true,
          requestId: true,
          status: true,
        },
      });
      if (!reservation || reservation.organizationId !== input.organizationId) {
        return { didSettle: false, clientId: null as string | null };
      }
      await this.lockOrganization(tx, reservation.organizationId);
      await this.lockMembership(tx, reservation.membershipId);
      if (reservation.clientId) await this.lockClientBudget(tx, reservation.clientId);
      const locked = await tx.$queryRaw<Array<{ status: UsageReservationStatus }>>`
        SELECT "status" FROM "UsageReservation"
        WHERE "id" = ${reservation.id}
        FOR UPDATE
      `;
      if (locked[0]?.status !== UsageReservationStatus.PENDING) {
        return { didSettle: false, clientId: null as string | null };
      }

      const totalTokens = input.promptTokens + input.completionTokens;
      await tx.usageLog.create({
        data: {
          organizationId: reservation.organizationId,
          userId: input.userId,
          conversationId: input.conversationId ?? null,
          provider: input.provider,
          model: input.model,
          promptTokens: input.promptTokens,
          completionTokens: input.completionTokens,
          estimatedCostCents: input.estimatedCostCents,
          clientId: reservation.clientId,
          requestId: reservation.requestId,
          status: input.status,
        },
      });
      await tx.membership.update({
        where: { id: reservation.membershipId },
        data: {
          spendUsedCents: { increment: input.estimatedCostCents },
          tokensUsed: { increment: totalTokens },
        },
      });
      await tx.organization.update({
        where: { id: reservation.organizationId },
        data: {
          monthlySpendUsedCents: { increment: input.estimatedCostCents },
          monthlyTokensUsed: { increment: totalTokens },
        },
      });
      if (reservation.clientId) {
        await this.addClientSpend(tx, reservation.clientId, input.estimatedCostCents);
      }
      await tx.usageReservation.updateMany({
        where: { id: reservation.id, status: UsageReservationStatus.PENDING },
        data: {
          status: UsageReservationStatus.COMPLETED,
          completedAt: new Date(),
        },
      });
      return { didSettle: true, clientId: reservation.clientId };
    });

    if (settled.didSettle && settled.clientId) {
      await this.notices.recordAfterSettle(input.organizationId, settled.clientId);
    }
    return { settled: settled.didSettle };
  }

  async release(id: string) {
    const existing = await this.prisma.usageReservation.findUnique({
      where: { id },
      select: {
        id: true,
        organizationId: true,
        membershipId: true,
        clientId: true,
        status: true,
      },
    });
    if (!existing || existing.status !== UsageReservationStatus.PENDING) {
      return { count: 0 };
    }
    return this.prisma.$transaction(async (tx) => {
      await this.setTenant(tx, existing.organizationId);
      await this.lockOrganization(tx, existing.organizationId);
      await this.lockMembership(tx, existing.membershipId);
      if (existing.clientId) await this.lockClientBudget(tx, existing.clientId);
      return tx.usageReservation.updateMany({
        where: { id: existing.id, status: UsageReservationStatus.PENDING },
        data: { status: UsageReservationStatus.RELEASED },
      });
    });
  }

  private async assertClientBudget(
    tx: Prisma.TransactionClient,
    clientId: string,
    reservedCostCents: number,
  ) {
    const budget = await tx.clientBudget.findUnique({ where: { clientId } });
    if (!budget) return;
    await this.rollBudgetPeriod(tx, budget.id, budget.periodStartedAt);
    const current = await tx.clientBudget.findUniqueOrThrow({ where: { id: budget.id } });
    if (
      current.enforcement !== ClientBudgetEnforcement.HARD ||
      current.monthlyLimitCents == null
    ) {
      return;
    }
    const pending = await this.pendingTotals(tx, { clientId });
    if (
      current.spentCents + pending.costCents + reservedCostCents >
      current.monthlyLimitCents
    ) {
      throw new ForbiddenException(
        'This request would exceed the client budget.',
      );
    }
  }

  private async addClientSpend(
    tx: Prisma.TransactionClient,
    clientId: string,
    costCents: number,
  ) {
    const budget = await tx.clientBudget.findUnique({ where: { clientId } });
    if (!budget) return;
    await this.rollBudgetPeriod(tx, budget.id, budget.periodStartedAt);
    await tx.clientBudget.update({
      where: { id: budget.id },
      data: { spentCents: { increment: costCents } },
    });
  }

  private async rollBudgetPeriod(
    tx: Prisma.TransactionClient,
    budgetId: string,
    periodStartedAt: Date,
  ) {
    const month = getUtcMonthStart();
    if (periodStartedAt >= month) return;
    await tx.clientBudget.updateMany({
      where: { id: budgetId, periodStartedAt: { lt: month } },
      data: { spentCents: 0, periodStartedAt: month },
    });
  }

  private async pendingTotals(
    tx: Prisma.TransactionClient,
    where: { organizationId?: string; membershipId?: string; clientId?: string },
  ) {
    const aggregate = await tx.usageReservation.aggregate({
      where: { ...where, status: UsageReservationStatus.PENDING },
      _sum: { reservedTokens: true, reservedCostCents: true },
    });
    return {
      tokens: aggregate._sum.reservedTokens ?? 0,
      costCents: aggregate._sum.reservedCostCents ?? 0,
    };
  }

  private assertWithinLimit(
    projected: number,
    limit: number | null,
    message: string,
  ) {
    if (limit && limit > 0 && projected > limit) {
      throw new ForbiddenException(message);
    }
  }

  private setTenant(tx: Prisma.TransactionClient, organizationId: string) {
    return tx.$executeRaw`
      SELECT set_config('app.organization_id', ${organizationId}, true)
    `;
  }

  private lockOrganization(tx: Prisma.TransactionClient, organizationId: string) {
    return tx.$queryRaw`
      SELECT "id" FROM "Organization" WHERE "id" = ${organizationId} FOR UPDATE
    `;
  }

  private lockMembership(tx: Prisma.TransactionClient, membershipId: string) {
    return tx.$queryRaw`
      SELECT "id" FROM "Membership" WHERE "id" = ${membershipId} FOR UPDATE
    `;
  }

  private lockClientBudget(tx: Prisma.TransactionClient, clientId: string) {
    return tx.$queryRaw`
      SELECT "id" FROM "ClientBudget" WHERE "clientId" = ${clientId} FOR UPDATE
    `;
  }
}
