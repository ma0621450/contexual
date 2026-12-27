import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectorActionRisk,
  ConnectorActionStatus,
  ConnectorLowRiskMode,
  ConnectorProvider,
  type Prisma,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import type { ChatStreamEvent } from '../chat/chat.types';
import { PrismaService } from '../database/prisma.service';
import { ActionPolicyRegistry } from './action-policy.registry';
import { ApprovalTokenService } from './approval-token.service';

const DEFAULT_APPROVAL_TTL_MS = 10 * 60_000;

export type SupervisionContext = {
  organizationId: string;
  userId: string;
  conversationId?: string | null;
  turnId?: string | null;
  connectionId?: string | null;
  provider?: ConnectorProvider | null;
};

export type AuthorizeResult =
  | {
      kind: 'execute';
      events: ChatStreamEvent[];
    }
  | {
      kind: 'pending';
      requestId: string;
      events: ChatStreamEvent[];
      text: string;
    };

@Injectable()
export class ConnectorSupervisionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly policies: ActionPolicyRegistry,
    private readonly tokens: ApprovalTokenService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
  ) {}

  isEnabled(): boolean {
    const raw = this.config.get<string>('CONNECTOR_SUPERVISION_ENABLED');
    if (raw == null || raw === '') return true;
    return !['0', 'false', 'off', 'no'].includes(raw.trim().toLowerCase());
  }

  /**
   * Gate before any connector/MCP mutation. READ always executes.
   * LOW_RISK respects user preference. HIGH_RISK always requires approval.
   */
  async authorizeOrEnqueue(
    toolName: string,
    args: Record<string, unknown>,
    ctx: SupervisionContext,
  ): Promise<AuthorizeResult> {
    if (!this.isEnabled()) {
      return { kind: 'execute', events: [] };
    }

    const policy = this.policies.get(toolName, args);
    if (policy.risk === ConnectorActionRisk.READ) {
      await this.recordActivity({
        ...ctx,
        provider: policy.provider ?? ctx.provider ?? null,
        toolName,
        risk: policy.risk,
        outcome: 'executed_read',
        details: { toolName },
      });
      return { kind: 'execute', events: [] };
    }

    if (policy.risk === ConnectorActionRisk.LOW_RISK) {
      const pref = await this.getPreference(ctx.organizationId, ctx.userId);
      if (pref.lowRiskMode === ConnectorLowRiskMode.AUTO) {
        await this.recordActivity({
          ...ctx,
          provider: policy.provider ?? ctx.provider ?? null,
          toolName,
          risk: policy.risk,
          outcome: 'executed_auto',
          details: { toolName },
        });
        return { kind: 'execute', events: [] };
      }
    }

    // Strip LLM confirm flag — never treat it as authorization.
    const safeArgs = { ...args };
    delete safeArgs.confirm;

    const summary = this.policies.renderSummary(toolName, safeArgs);
    const payloadHash = this.tokens.payloadHash(toolName, safeArgs);
    const idempotencyKey = this.tokens.idempotencyKey({
      toolName,
      args: safeArgs,
      keys: policy.idempotencyArgKeys,
      conversationId: ctx.conversationId,
      turnId: ctx.turnId,
    });
    const ttlMs =
      Number(this.config.get('CONNECTOR_APPROVAL_TTL_MS')) ||
      DEFAULT_APPROVAL_TTL_MS;
    const expiresAt = new Date(Date.now() + ttlMs);
    const approval = this.tokens.mint();

    const existing = await this.prisma.withTenant(ctx.organizationId, (tx) =>
      tx.connectorActionRequest.findUnique({
        where: {
          organizationId_userId_idempotencyKey: {
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            idempotencyKey,
          },
        },
      }),
    );

    if (
      existing &&
      (existing.status === ConnectorActionStatus.PENDING ||
        existing.status === ConnectorActionStatus.APPROVED) &&
      existing.expiresAt.getTime() > Date.now() &&
      existing.payloadHash === payloadHash
    ) {
      return this.pendingResult(existing.id, {
        title: existing.title,
        summary: existing.summary,
        consequences: existing.consequences,
        risk: existing.risk,
        expiresAt: existing.expiresAt,
        provider: existing.provider,
        toolName: existing.toolName,
      });
    }

    const request = await this.prisma.withTenant(ctx.organizationId, async (tx) => {
      if (existing) {
        await tx.connectorActionRequest.delete({ where: { id: existing.id } });
      }
      return tx.connectorActionRequest.create({
        data: {
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          conversationId: ctx.conversationId ?? null,
          connectionId: ctx.connectionId ?? null,
          provider: policy.provider ?? ctx.provider ?? null,
          toolName,
          risk: policy.risk,
          title: policy.title,
          summary,
          consequences: policy.consequences,
          argsJson: safeArgs as Prisma.InputJsonValue,
          payloadHash,
          status: ConnectorActionStatus.PENDING,
          expiresAt,
          approvalTokenHash: approval.hash,
          idempotencyKey,
        },
      });
    });

    await this.audit.record({
      organizationId: ctx.organizationId,
      actorId: ctx.userId,
      action: 'connector.action_requested',
      details: {
        requestId: request.id,
        toolName,
        risk: policy.risk,
        provider: policy.provider,
      },
    });

    await this.recordActivity({
      ...ctx,
      provider: policy.provider ?? ctx.provider ?? null,
      toolName,
      risk: policy.risk,
      outcome: 'pending_approval',
      requestId: request.id,
      details: { toolName, summary },
    });

    return this.pendingResult(request.id, {
      title: policy.title,
      summary,
      consequences: policy.consequences,
      risk: policy.risk,
      expiresAt,
      provider: policy.provider,
      toolName,
    });
  }

  async listPending(organizationId: string, userId: string) {
    await this.expireStale(organizationId, userId);
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorActionRequest.findMany({
        where: {
          organizationId,
          userId,
          status: ConnectorActionStatus.PENDING,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    );
  }

  async listRecent(organizationId: string, userId: string, limit = 50) {
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorActionRequest.findMany({
        where: { organizationId, userId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    );
  }

  async listActivity(organizationId: string, userId: string, limit = 50) {
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorActivityEvent.findMany({
        where: { organizationId, userId },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    );
  }

  async getPreference(organizationId: string, userId: string) {
    const row = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorActionPreference.findUnique({
        where: {
          organizationId_userId: { organizationId, userId },
        },
      }),
    );
    return {
      lowRiskMode: row?.lowRiskMode ?? ConnectorLowRiskMode.ASK,
    };
  }

  async setPreference(
    organizationId: string,
    user: AuthUser,
    lowRiskMode: ConnectorLowRiskMode,
  ) {
    const row = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorActionPreference.upsert({
        where: {
          organizationId_userId: {
            organizationId,
            userId: user.id,
          },
        },
        create: {
          organizationId,
          userId: user.id,
          lowRiskMode,
        },
        update: { lowRiskMode },
      }),
    );
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'connector.preference_updated',
      details: { lowRiskMode },
    });
    return { lowRiskMode: row.lowRiskMode };
  }

  /**
   * Approve a pending request and return args + execution permit for the caller
   * to run the underlying tool once.
   */
  async approve(
    organizationId: string,
    user: AuthUser,
    requestId: string,
  ): Promise<{
    requestId: string;
    toolName: string;
    args: Record<string, unknown>;
    executionToken: string;
    provider: ConnectorProvider | null;
    risk: ConnectorActionRisk;
  }> {
    await this.expireStale(organizationId, user.id);
    const execution = this.tokens.mint();

    const updated = await this.prisma.withTenant(organizationId, async (tx) => {
      const row = await tx.connectorActionRequest.findFirst({
        where: { id: requestId, organizationId, userId: user.id },
      });
      if (!row) throw new NotFoundException('Approval request not found');
      if (row.status !== ConnectorActionStatus.PENDING) {
        throw new BadRequestException(`Request is ${row.status}`);
      }
      if (row.expiresAt.getTime() <= Date.now()) {
        await tx.connectorActionRequest.update({
          where: { id: row.id },
          data: { status: ConnectorActionStatus.EXPIRED },
        });
        throw new BadRequestException('Approval request expired');
      }

      return tx.connectorActionRequest.update({
        where: { id: row.id },
        data: {
          status: ConnectorActionStatus.APPROVED,
          decidedAt: new Date(),
          executionTokenHash: execution.hash,
        },
      });
    });

    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'connector.action_approved',
      details: {
        requestId: updated.id,
        toolName: updated.toolName,
        risk: updated.risk,
      },
    });

    await this.recordActivity({
      organizationId,
      userId: user.id,
      provider: updated.provider,
      connectionId: updated.connectionId,
      toolName: updated.toolName,
      risk: updated.risk,
      outcome: 'approved',
      requestId: updated.id,
    });

    return {
      requestId: updated.id,
      toolName: updated.toolName,
      args: (updated.argsJson as Record<string, unknown>) ?? {},
      executionToken: execution.plaintext,
      provider: updated.provider,
      risk: updated.risk,
    };
  }

  async reject(organizationId: string, user: AuthUser, requestId: string) {
    const updated = await this.prisma.withTenant(organizationId, async (tx) => {
      const row = await tx.connectorActionRequest.findFirst({
        where: { id: requestId, organizationId, userId: user.id },
      });
      if (!row) throw new NotFoundException('Approval request not found');
      if (row.status !== ConnectorActionStatus.PENDING) {
        throw new BadRequestException(`Request is ${row.status}`);
      }
      return tx.connectorActionRequest.update({
        where: { id: row.id },
        data: {
          status: ConnectorActionStatus.REJECTED,
          decidedAt: new Date(),
        },
      });
    });

    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'connector.action_rejected',
      details: {
        requestId: updated.id,
        toolName: updated.toolName,
        risk: updated.risk,
      },
    });

    await this.recordActivity({
      organizationId,
      userId: user.id,
      provider: updated.provider,
      connectionId: updated.connectionId,
      toolName: updated.toolName,
      risk: updated.risk,
      outcome: 'rejected',
      requestId: updated.id,
    });

    return { id: updated.id, status: updated.status };
  }

  /**
   * Redeem one-time execution token and mark EXECUTING. Caller must then
   * call markExecuted / markFailed.
   */
  async beginExecution(
    organizationId: string,
    userId: string,
    requestId: string,
    executionToken: string,
    expectedArgs?: Record<string, unknown>,
  ) {
    const row = await this.prisma.withTenant(organizationId, async (tx) => {
      const current = await tx.connectorActionRequest.findFirst({
        where: { id: requestId, organizationId, userId },
      });
      if (!current) throw new NotFoundException('Approval request not found');
      if (current.status !== ConnectorActionStatus.APPROVED) {
        throw new BadRequestException(`Request is ${current.status}`);
      }
      if (current.expiresAt.getTime() <= Date.now()) {
        await tx.connectorActionRequest.update({
          where: { id: current.id },
          data: { status: ConnectorActionStatus.EXPIRED },
        });
        throw new BadRequestException('Approval request expired');
      }
      if (current.tokenUsedAt) {
        throw new ForbiddenException('Execution token already used');
      }
      if (
        !this.tokens.matches(executionToken, current.executionTokenHash)
      ) {
        throw new ForbiddenException('Invalid execution token');
      }
      if (expectedArgs) {
        const hash = this.tokens.payloadHash(current.toolName, expectedArgs);
        if (hash !== current.payloadHash) {
          throw new BadRequestException(
            'Action parameters changed; request a new approval',
          );
        }
      }

      return tx.connectorActionRequest.updateMany({
        where: {
          id: current.id,
          status: ConnectorActionStatus.APPROVED,
          tokenUsedAt: null,
        },
        data: {
          status: ConnectorActionStatus.EXECUTING,
          tokenUsedAt: new Date(),
        },
      }).then(async (result) => {
        if (result.count !== 1) {
          throw new ForbiddenException('Could not claim execution');
        }
        return tx.connectorActionRequest.findUniqueOrThrow({
          where: { id: current.id },
        });
      });
    });

    return {
      toolName: row.toolName,
      args: (row.argsJson as Record<string, unknown>) ?? {},
      provider: row.provider,
      risk: row.risk,
      connectionId: row.connectionId,
    };
  }

  async markExecuted(
    organizationId: string,
    userId: string,
    requestId: string,
    resultSummary: string,
  ) {
    const row = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorActionRequest.update({
        where: { id: requestId },
        data: {
          status: ConnectorActionStatus.EXECUTED,
          executedAt: new Date(),
          resultSummary: resultSummary.slice(0, 2000),
        },
      }),
    );

    await this.audit.record({
      organizationId,
      actorId: userId,
      action: 'connector.action_executed',
      details: {
        requestId,
        toolName: row.toolName,
        risk: row.risk,
      },
    });

    await this.recordActivity({
      organizationId,
      userId,
      provider: row.provider,
      connectionId: row.connectionId,
      toolName: row.toolName,
      risk: row.risk,
      outcome: 'executed',
      requestId,
      details: { resultSummary: resultSummary.slice(0, 200) },
    });
  }

  async markFailed(
    organizationId: string,
    userId: string,
    requestId: string,
    error: string,
  ) {
    const row = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorActionRequest.update({
        where: { id: requestId },
        data: {
          status: ConnectorActionStatus.FAILED,
          errorMessage: error.slice(0, 2000),
          executedAt: new Date(),
        },
      }),
    );

    await this.audit.record({
      organizationId,
      actorId: userId,
      action: 'connector.action_failed',
      details: {
        requestId,
        toolName: row.toolName,
        risk: row.risk,
      },
    });

    await this.recordActivity({
      organizationId,
      userId,
      provider: row.provider,
      connectionId: row.connectionId,
      toolName: row.toolName,
      risk: row.risk,
      outcome: 'failed',
      requestId,
      details: { error: error.slice(0, 200) },
    });
  }

  async getRequestForUser(
    organizationId: string,
    userId: string,
    requestId: string,
  ) {
    const row = await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorActionRequest.findFirst({
        where: { id: requestId, organizationId, userId },
      }),
    );
    if (!row) throw new NotFoundException('Approval request not found');
    return row;
  }

  private pendingResult(
    requestId: string,
    meta: {
      title: string;
      summary: string;
      consequences: string;
      risk: ConnectorActionRisk;
      expiresAt: Date;
      provider: ConnectorProvider | null;
      toolName: string;
    },
  ): AuthorizeResult {
    const events: ChatStreamEvent[] = [
      {
        type: 'approval_required',
        requestId,
        title: meta.title,
        summary: meta.summary,
        consequences: meta.consequences,
        risk: meta.risk,
        expiresAt: meta.expiresAt.toISOString(),
        provider: meta.provider,
        toolName: meta.toolName,
      },
    ];
    return {
      kind: 'pending',
      requestId,
      events,
      text: `Awaiting user approval for "${meta.summary}". Consequences: ${meta.consequences}. Do not claim this action succeeded until approval completes.`,
    };
  }

  private async expireStale(organizationId: string, userId: string) {
    await this.prisma.withTenant(organizationId, (tx) =>
      tx.connectorActionRequest.updateMany({
        where: {
          organizationId,
          userId,
          status: {
            in: [
              ConnectorActionStatus.PENDING,
              ConnectorActionStatus.APPROVED,
            ],
          },
          expiresAt: { lte: new Date() },
        },
        data: { status: ConnectorActionStatus.EXPIRED },
      }),
    );
  }

  private async recordActivity(input: {
    organizationId: string;
    userId: string;
    provider?: ConnectorProvider | null;
    connectionId?: string | null;
    toolName: string;
    risk: ConnectorActionRisk;
    outcome: string;
    requestId?: string | null;
    details?: Prisma.InputJsonValue;
  }) {
    try {
      await this.prisma.withTenant(input.organizationId, (tx) =>
        tx.connectorActivityEvent.create({
          data: {
            organizationId: input.organizationId,
            userId: input.userId,
            provider: input.provider ?? null,
            connectionId: input.connectionId ?? null,
            toolName: input.toolName,
            risk: input.risk,
            outcome: input.outcome,
            requestId: input.requestId ?? null,
            details: input.details,
          },
        }),
      );
    } catch {
      // Activity is best-effort; do not block tool execution.
    }
  }
}
