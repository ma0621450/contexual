import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { MembershipRole, OrganizationExportJobStatus } from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { getActiveMembership } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { getUtcMonthStart } from '../common/usage/usage-period';
import { PrismaService } from '../database/prisma.service';
import { StorageService } from '../files/storage.service';
import { ClientAccessService } from './client-access.service';
import { csvRow } from './csv';

const SYNC_ROW_LIMIT = 10_000;

const CSV_HEADER = [
  'periodStartUtc',
  'periodEndUtc',
  'currency',
  'costBasis',
  'organizationId',
  'clientId',
  'clientName',
  'clientReference',
  'workspace',
  'userId',
  'userName',
  'conversationId',
  'provider',
  'model',
  'promptTokens',
  'completionTokens',
  'totalTokens',
  'estimatedCostCents',
  'usageStatus',
  'createdAtUtc',
];

@Injectable()
export class ClientUsageService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ClientAccessService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async clientReport(
    organizationId: string,
    user: AuthUser,
    clientId: string,
    range?: { from?: string; to?: string },
  ) {
    await this.view(organizationId, user, clientId);
    const period = this.period(range);
    return this.summarize(organizationId, period, { clientId });
  }

  async organizationReport(
    organizationId: string,
    user: AuthUser,
    range?: { from?: string; to?: string },
  ) {
    this.requireAdmin(user);
    const period = this.period(range);
    const [logs, clients] = await Promise.all([
      this.prisma.usageLog.findMany({
        where: {
          organizationId,
          createdAt: { gte: period.from, lt: period.to },
        },
        select: {
          clientId: true,
          promptTokens: true,
          completionTokens: true,
          estimatedCostCents: true,
        },
      }),
      this.prisma.withTenant(organizationId, (tx) =>
        tx.clientWorkspace.findMany({
          where: { organizationId },
          select: { id: true, name: true, referenceCode: true },
        }),
      ),
    ]);
    const groups = new Map<
      string,
      { clientId: string | null; clientName: string; requests: number; promptTokens: number; completionTokens: number; estimatedCostCents: number }
    >();
    const orgKey = 'organization';
    groups.set(orgKey, {
      clientId: null,
      clientName: 'Organization workspace',
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      estimatedCostCents: 0,
    });
    for (const client of clients) {
      groups.set(client.id, {
        clientId: client.id,
        clientName: client.name,
        requests: 0,
        promptTokens: 0,
        completionTokens: 0,
        estimatedCostCents: 0,
      });
    }
    for (const log of logs) {
      const key = log.clientId ?? orgKey;
      const row = groups.get(key) ?? groups.get(orgKey)!;
      row.requests += 1;
      row.promptTokens += log.promptTokens;
      row.completionTokens += log.completionTokens;
      row.estimatedCostCents += log.estimatedCostCents;
    }
    return {
      ...period,
      currency: 'USD',
      costBasis: 'catalog_estimate' as const,
      rows: [...groups.values()].map((row) => ({
        ...row,
        totalTokens: row.promptTokens + row.completionTokens,
      })),
    };
  }

  async exportClient(
    organizationId: string,
    user: AuthUser,
    clientId: string,
    range?: { from?: string; to?: string },
  ) {
    const context = await this.view(organizationId, user, clientId);
    if (!context.canManage && getActiveMembership(user)?.role !== MembershipRole.ADMIN) {
      throw new ForbiddenException('You cannot export this client');
    }
    return this.exportRows(organizationId, user, this.period(range), clientId);
  }

  async exportOrganization(
    organizationId: string,
    user: AuthUser,
    range?: { from?: string; to?: string },
  ) {
    this.requireAdmin(user);
    return this.exportRows(organizationId, user, this.period(range), null);
  }

  async exportJob(organizationId: string, user: AuthUser, jobId: string) {
    const job = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientUsageExportJob.findFirst({
        where: { id: jobId, organizationId, requestedById: user.id },
      }),
    );
    if (!job) throw new NotFoundException('Export not found');
    if (job.status !== OrganizationExportJobStatus.READY || !job.storageKey) {
      return { status: job.status };
    }
    const body = await this.storage.get(job.storageKey);
    return { status: job.status, filename: 'client-usage.csv', body };
  }

  async runNextExport() {
    const job = await this.prisma.clientUsageExportJob.findFirst({
      where: {
        status: OrganizationExportJobStatus.PENDING,
        runAfter: { lte: new Date() },
        lockedAt: null,
      },
      orderBy: { createdAt: 'asc' },
    });
    if (!job) return;
    const claimed = await this.prisma.clientUsageExportJob.updateMany({
      where: { id: job.id, lockedAt: null, status: OrganizationExportJobStatus.PENDING },
      data: { lockedAt: new Date(), status: OrganizationExportJobStatus.PROCESSING },
    });
    if (claimed.count !== 1) return;
    try {
      const csv = await this.buildCsv(job.organizationId, {
        from: job.periodStart,
        to: job.periodEnd,
      }, job.clientId);
      const key = `exports/${job.organizationId}/client-usage/${job.id}.csv`;
      await this.storage.put(key, Buffer.from(csv), 'text/csv');
      await this.prisma.clientUsageExportJob.update({
        where: { id: job.id },
        data: {
          status: OrganizationExportJobStatus.READY,
          storageKey: key,
          byteSize: Buffer.byteLength(csv),
          completedAt: new Date(),
          lockedAt: null,
        },
      });
    } catch (error) {
      await this.prisma.clientUsageExportJob.update({
        where: { id: job.id },
        data: {
          status:
            job.attempts + 1 >= job.maxAttempts
              ? OrganizationExportJobStatus.FAILED
              : OrganizationExportJobStatus.PENDING,
          attempts: { increment: 1 },
          lastError: error instanceof Error ? error.message.slice(0, 500) : 'Export failed',
          lockedAt: null,
          runAfter: new Date(Date.now() + 60_000),
        },
      });
    }
  }

  private async exportRows(
    organizationId: string,
    user: AuthUser,
    period: { from: Date; to: Date },
    clientId: string | null,
  ) {
    const count = await this.prisma.usageLog.count({
      where: this.where(organizationId, period, clientId),
    });
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'client.usage_exported',
      details: { clientId, rows: count },
    });
    if (count > SYNC_ROW_LIMIT) {
      const job = await this.prisma.withTenant(organizationId, (tx) =>
        tx.clientUsageExportJob.create({
          data: {
            organizationId,
            clientId,
            requestedById: user.id,
            periodStart: period.from,
            periodEnd: period.to,
          },
          select: { id: true, status: true },
        }),
      );
      return { mode: 'job' as const, job };
    }
    const csv = await this.buildCsv(organizationId, period, clientId);
    return { mode: 'csv' as const, csv };
  }

  private async summarize(
    organizationId: string,
    period: { from: Date; to: Date },
    filter: { clientId: string },
  ) {
    const where = this.where(organizationId, period, filter.clientId);
    const logs = await this.prisma.usageLog.findMany({
      where,
      select: {
        provider: true,
        model: true,
        userId: true,
        promptTokens: true,
        completionTokens: true,
        estimatedCostCents: true,
        createdAt: true,
      },
    });
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(logs.map((log) => log.userId))] } },
      select: { id: true, name: true },
    });
    const names = new Map(users.map((user) => [user.id, user.name]));
    return {
      ...period,
      currency: 'USD',
      costBasis: 'catalog_estimate' as const,
      totals: this.bucket(logs),
      byProvider: this.group(logs, (log) => log.provider),
      byModel: this.group(logs, (log) => log.model),
      byUser: this.group(logs, (log) => log.userId).map((row) => ({
        ...row,
        userName: names.get(row.key) ?? row.key,
      })),
      byDay: this.group(logs, (log) => log.createdAt.toISOString().slice(0, 10)),
    };
  }

  private async buildCsv(
    organizationId: string,
    period: { from: Date; to: Date },
    clientId: string | null,
  ) {
    const logs = await this.prisma.usageLog.findMany({
      where: this.where(organizationId, period, clientId),
      orderBy: { createdAt: 'asc' },
      take: SYNC_ROW_LIMIT,
    });
    const [users, clients] = await Promise.all([
      this.prisma.user.findMany({
        where: { id: { in: [...new Set(logs.map((log) => log.userId))] } },
        select: { id: true, name: true },
      }),
      this.prisma.withTenant(organizationId, (tx) =>
        tx.clientWorkspace.findMany({
          where: { organizationId },
          select: { id: true, name: true, referenceCode: true },
        }),
      ),
    ]);
    const userNames = new Map(users.map((user) => [user.id, user.name]));
    const clientNames = new Map(clients.map((client) => [client.id, client]));
    const lines = [csvRow(CSV_HEADER)];
    for (const log of logs) {
      const client = log.clientId ? clientNames.get(log.clientId) : undefined;
      lines.push(
        csvRow([
          period.from.toISOString(),
          period.to.toISOString(),
          'USD',
          'catalog_estimate',
          organizationId,
          log.clientId,
          client?.name ?? (log.clientId ? '' : 'Organization workspace'),
          client?.referenceCode,
          log.clientId ? 'client' : 'organization',
          log.userId,
          userNames.get(log.userId) ?? '',
          log.conversationId,
          log.provider,
          log.model,
          log.promptTokens,
          log.completionTokens,
          log.promptTokens + log.completionTokens,
          log.estimatedCostCents,
          log.status ?? 'legacy',
          log.createdAt.toISOString(),
        ]),
      );
    }
    return lines.join('\n');
  }

  private where(
    organizationId: string,
    period: { from: Date; to: Date },
    clientId: string | null,
  ) {
    return {
      organizationId,
      createdAt: { gte: period.from, lt: period.to },
      ...(clientId ? { clientId } : {}),
    };
  }

  private period(range?: { from?: string; to?: string }) {
    const from = range?.from ? new Date(range.from) : getUtcMonthStart();
    const to = range?.to
      ? new Date(range.to)
      : new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from >= to) {
      throw new ForbiddenException('Choose a valid reporting period');
    }
    return { from, to };
  }

  private bucket(
    logs: { promptTokens: number; completionTokens: number; estimatedCostCents: number }[],
  ) {
    return logs.reduce<{
      requests: number;
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      estimatedCostCents: number;
    }>(
      (sum, log) => ({
        requests: sum.requests + 1,
        promptTokens: sum.promptTokens + log.promptTokens,
        completionTokens: sum.completionTokens + log.completionTokens,
        totalTokens: sum.totalTokens + log.promptTokens + log.completionTokens,
        estimatedCostCents: sum.estimatedCostCents + log.estimatedCostCents,
      }),
      {
        requests: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostCents: 0,
      },
    );
  }

  private group<T extends { promptTokens: number; completionTokens: number; estimatedCostCents: number }>(
    logs: T[],
    keyOf: (log: T) => string,
  ) {
    const groups = new Map<string, ReturnType<ClientUsageService['bucket']> & { key: string }>();
    for (const log of logs) {
      const key = keyOf(log);
      const current = groups.get(key) ?? {
        key,
        requests: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostCents: 0,
      };
      current.requests += 1;
      current.promptTokens += log.promptTokens;
      current.completionTokens += log.completionTokens;
      current.totalTokens += log.promptTokens + log.completionTokens;
      current.estimatedCostCents += log.estimatedCostCents;
      groups.set(key, current);
    }
    return [...groups.values()];
  }

  private async view(organizationId: string, user: AuthUser, clientId: string) {
    const membership = getActiveMembership(user);
    if (!membership) {
      throw new ForbiddenException('You do not have active access to this organization');
    }
    return this.access.requireClient(
      organizationId,
      { userId: user.id, orgRole: membership.role },
      clientId,
      'view',
    );
  }

  private requireAdmin(user: AuthUser) {
    if (getActiveMembership(user)?.role !== MembershipRole.ADMIN) {
      throw new ForbiddenException('Only an organization admin can view client comparison');
    }
  }
}
