import { Injectable, Logger } from '@nestjs/common';
import {
  ClientAssignmentRole,
  ClientBudgetEnforcement,
  ClientBudgetNoticeStatus,
  MembershipRole,
  Prisma,
} from '@contexual/database';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { MailService } from '../mail/mail.service';

@Injectable()
export class ClientBudgetNoticeService {
  private readonly logger = new Logger(ClientBudgetNoticeService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Runs only after usage has committed. Failures are logged and never thrown
   * to the chat or ledger caller.
   */
  async recordAfterSettle(organizationId: string, clientId: string) {
    try {
      await this.claimAndSend(organizationId, clientId);
    } catch (error) {
      this.logger.error(
        `Client budget notice failed for ${clientId}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async claimAndSend(organizationId: string, clientId: string) {
    const budget = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientBudget.findFirst({
        where: { organizationId, clientId },
      }),
    );
    if (
      !budget ||
      budget.enforcement === ClientBudgetEnforcement.OFF ||
      budget.monthlyLimitCents == null ||
      budget.monthlyLimitCents <= 0
    ) {
      return;
    }
    const percent = (budget.spentCents / budget.monthlyLimitCents) * 100;
    for (const threshold of budget.warningPercentages) {
      if (percent < threshold) continue;
      try {
        await this.prisma.withTenant(organizationId, (tx) =>
          tx.clientBudgetNotice.create({
            data: {
              organizationId,
              clientId,
              periodStartedAt: budget.periodStartedAt,
              thresholdPercent: threshold,
            },
          }),
        );
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          continue;
        }
        throw error;
      }
      await this.deliver(organizationId, clientId, budget.periodStartedAt, threshold);
    }
  }

  async deliver(
    organizationId: string,
    clientId: string,
    periodStartedAt: Date,
    threshold: number,
  ) {
    const notice = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientBudgetNotice.findUnique({
        where: {
          clientId_periodStartedAt_thresholdPercent: {
            clientId,
            periodStartedAt,
            thresholdPercent: threshold,
          },
        },
      }),
    );
    if (!notice || notice.status === ClientBudgetNoticeStatus.SENT) return;
    if (notice.attempts >= notice.maxAttempts) {
      await this.mark(organizationId, notice.id, ClientBudgetNoticeStatus.FAILED, notice.lastError);
      return;
    }
    try {
      const [client, admins, managers] = await Promise.all([
        this.prisma.withTenant(organizationId, (tx) =>
          tx.clientWorkspace.findFirst({
            where: { id: clientId, organizationId },
            select: { name: true },
          }),
        ),
        this.prisma.membership.findMany({
          where: {
            organizationId,
            role: MembershipRole.ADMIN,
            suspended: false,
          },
          select: { user: { select: { id: true, email: true, name: true } } },
        }),
        this.prisma.withTenant(organizationId, (tx) =>
          tx.clientAssignment.findMany({
            where: { clientId, role: ClientAssignmentRole.MANAGER },
            select: { user: { select: { id: true, email: true, name: true } } },
          }),
        ),
      ]);
      const recipients = new Map<string, { id: string; email: string; name: string }>();
      for (const row of [...admins, ...managers]) {
        recipients.set(row.user.id, row.user);
      }
      const period = periodStartedAt.toISOString();
      for (const recipient of recipients.values()) {
        await this.mail.sendClientBudgetWarning({
          to: recipient.email,
          name: recipient.name,
          clientName: client?.name ?? 'Client',
          threshold,
          idempotencyKey: `client-budget:${clientId}:${period}:${threshold}:${recipient.id}`,
        });
      }
      await this.audit.record({
        organizationId,
        actorId: null,
        action: 'client.budget_warning',
        details: { clientId, threshold, periodStartedAt: period },
      });
      await this.mark(organizationId, notice.id, ClientBudgetNoticeStatus.SENT, null);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Notice delivery failed';
      const attempts = notice.attempts + 1;
      await this.prisma.withTenant(organizationId, (tx) =>
        tx.clientBudgetNotice.update({
          where: { id: notice.id },
          data: {
            attempts,
            lastError: message.slice(0, 500),
            runAfter: new Date(Date.now() + 60_000),
            status:
              attempts >= notice.maxAttempts
                ? ClientBudgetNoticeStatus.FAILED
                : ClientBudgetNoticeStatus.PENDING,
          },
        }),
      );
    }
  }

  private mark(
    organizationId: string,
    id: string,
    status: ClientBudgetNoticeStatus,
    lastError: string | null,
  ) {
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.clientBudgetNotice.update({
        where: { id },
        data: { status, lastError },
      }),
    );
  }
}
