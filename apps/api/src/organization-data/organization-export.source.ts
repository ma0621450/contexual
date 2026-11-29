import { Readable } from 'stream';
import { FileProcessingStatus, MemoryScope, Prisma } from '@contexual/database';
import type { PrismaService } from '../database/prisma.service';
import type { StorageService } from '../files/storage.service';
import { ExportFailure, assertOwnedFileKey } from './export-key';

const PAGE = 100;
const SECRET_KEY =
  /password|token|secret|ciphertext|apikey|authorization|proof|storagekey|embedding|otp/i;

export type ConversationDetail = {
  id: string;
  userId: string;
  title: string;
  provider: string;
  model: string;
  folderId: string | null;
  pinnedAt: string | null;
  instructions: string | null;
  isShared: boolean;
  shareExpiresAt: string | null;
  activeLeafId: string | null;
  webSearchEnabled: boolean;
  isArchived: boolean;
  lastActivityAt: string;
  createdAt: string;
  updatedAt: string;
};

export type ExportFileRecord = {
  id: string;
  filename: string;
  mimeType: string;
  detectedMimeType: string | null;
  sizeBytes: number;
  createdAt: string;
  processingStatus: string;
  uploadedById: string;
  includeBytes: boolean;
};

export interface OrganizationExportReader {
  organization(): Promise<{
    profile: Record<string, unknown>;
    settings: Record<string, unknown>;
  }>;
  members(): AsyncIterable<unknown>;
  invites(): AsyncIterable<unknown>;
  providers(): AsyncIterable<unknown>;
  folders(): AsyncIterable<unknown>;
  conversations(): AsyncIterable<{
    index: Record<string, unknown>;
    detail: ConversationDetail;
  }>;
  messages(conversationId: string): AsyncIterable<unknown>;
  memories(): AsyncIterable<unknown>;
  files(): AsyncIterable<ExportFileRecord>;
  openFile(fileId: string): Promise<Readable>;
  usageSummary(): Promise<Record<string, unknown>>;
  usageLogs(): AsyncIterable<unknown>;
  auditLogs(): AsyncIterable<unknown>;
}

export class PrismaOrganizationExportReader implements OrganizationExportReader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly organizationId: string,
  ) {}

  async organization() {
    const organization = await this.page((tx) =>
      tx.organization.findUnique({
        where: { id: this.organizationId },
        select: {
          id: true,
          name: true,
          slug: true,
          organizationType: true,
          teamSize: true,
          planTier: true,
          maxMembers: true,
          monthlySpendLimitCents: true,
          monthlySpendUsedCents: true,
          monthlyTokenLimit: true,
          monthlyTokensUsed: true,
          usagePeriodStartedAt: true,
          subscriptionStatus: true,
          publicSharingPolicy: true,
          publicShareMaxExpiry: true,
          conversationRetentionDays: true,
          fileRetentionDays: true,
          createdAt: true,
        },
      }),
    );
    if (!organization) throw new ExportFailure('organization_missing');
    return {
      profile: {
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        organizationType: organization.organizationType,
        teamSize: organization.teamSize,
        planTier: organization.planTier,
        maxMembers: organization.maxMembers,
        monthlySpendLimitCents: organization.monthlySpendLimitCents,
        monthlySpendUsedCents: organization.monthlySpendUsedCents,
        monthlyTokenLimit: organization.monthlyTokenLimit,
        monthlyTokensUsed: organization.monthlyTokensUsed,
        usagePeriodStartedAt: organization.usagePeriodStartedAt.toISOString(),
        subscriptionStatus: organization.subscriptionStatus,
        createdAt: organization.createdAt.toISOString(),
      },
      settings: {
        publicSharingPolicy: organization.publicSharingPolicy,
        publicShareMaxExpiry: organization.publicShareMaxExpiry,
        conversationRetentionDays: organization.conversationRetentionDays,
        fileRetentionDays: organization.fileRetentionDays,
      },
    };
  }

  members() {
    return this.pages(async (cursor) => {
      const rows = await this.page((tx) =>
        tx.membership.findMany({
          where: {
            organizationId: this.organizationId,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: PAGE,
          select: {
            id: true,
            role: true,
            suspended: true,
            spendLimitCents: true,
            spendUsedCents: true,
            tokenLimit: true,
            tokensUsed: true,
            createdAt: true,
            user: { select: { id: true, name: true, email: true } },
          },
        }),
      );
      return {
        cursor: rows.at(-1)?.id ?? null,
        values: rows.map((row) => ({
          userId: row.user.id,
          name: row.user.name,
          email: row.user.email,
          role: row.role,
          suspended: row.suspended,
          spendLimitCents: row.spendLimitCents,
          spendUsedCents: row.spendUsedCents,
          tokenLimit: row.tokenLimit,
          tokensUsed: row.tokensUsed,
          joinedAt: row.createdAt.toISOString(),
        })),
      };
    });
  }

  invites() {
    return this.pages(async (cursor) => {
      const rows = await this.page((tx) =>
        tx.invite.findMany({
          where: {
            organizationId: this.organizationId,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: PAGE,
          select: {
            id: true,
            email: true,
            role: true,
            status: true,
            expiresAt: true,
            createdAt: true,
          },
        }),
      );
      return {
        cursor: rows.at(-1)?.id ?? null,
        values: rows.map((row) => ({
          id: row.id,
          email: row.email,
          role: row.role,
          status: row.status,
          expiresAt: row.expiresAt.toISOString(),
          createdAt: row.createdAt.toISOString(),
        })),
      };
    });
  }

  providers() {
    return this.pages(async (cursor) => {
      const rows = await this.page((tx) =>
        tx.organizationProvider.findMany({
          where: {
            organizationId: this.organizationId,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: PAGE,
          select: {
            id: true,
            provider: true,
            defaultModel: true,
            enabledModels: true,
            connectedAt: true,
            connectedById: true,
          },
        }),
      );
      return {
        cursor: rows.at(-1)?.id ?? null,
        values: rows.map((row) => ({
          provider: row.provider,
          connected: true,
          defaultModel: row.defaultModel,
          enabledModels: row.enabledModels,
          connectedAt: row.connectedAt.toISOString(),
          connectedById: row.connectedById,
        })),
      };
    });
  }

  folders() {
    return this.pages(async (cursor) => {
      const rows = await this.page((tx) =>
        tx.chatFolder.findMany({
          where: {
            organizationId: this.organizationId,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: PAGE,
          select: {
            id: true,
            userId: true,
            name: true,
            instructions: true,
            defaultModel: true,
            createdAt: true,
            updatedAt: true,
            files: { select: { fileId: true } },
          },
        }),
      );
      return {
        cursor: rows.at(-1)?.id ?? null,
        values: rows.map((row) => ({
          id: row.id,
          userId: row.userId,
          name: row.name,
          instructions: row.instructions,
          defaultModel: row.defaultModel,
          fileIds: row.files.map((file) => file.fileId),
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
      };
    });
  }

  async *conversations() {
    let cursor: { createdAt: Date; id: string } | null = null;
    for (;;) {
      const rows = await this.page((tx) =>
        tx.conversation.findMany({
          where: {
            organizationId: this.organizationId,
            ...(cursor
              ? {
                  OR: [
                    { createdAt: { gt: cursor.createdAt } },
                    {
                      createdAt: cursor.createdAt,
                      id: { gt: cursor.id },
                    },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: PAGE,
          select: {
            id: true,
            userId: true,
            title: true,
            provider: true,
            model: true,
            folderId: true,
            pinnedAt: true,
            instructions: true,
            isShared: true,
            shareExpiresAt: true,
            activeLeafId: true,
            webSearchEnabled: true,
            isArchived: true,
            lastActivityAt: true,
            createdAt: true,
            updatedAt: true,
          },
        }),
      );
      if (rows.length === 0) return;
      for (const row of rows) {
        const detail: ConversationDetail = {
          id: row.id,
          userId: row.userId,
          title: row.title,
          provider: row.provider,
          model: row.model,
          folderId: row.folderId,
          pinnedAt: row.pinnedAt?.toISOString() ?? null,
          instructions: row.instructions,
          isShared: row.isShared,
          shareExpiresAt: row.shareExpiresAt?.toISOString() ?? null,
          activeLeafId: row.activeLeafId,
          webSearchEnabled: row.webSearchEnabled,
          isArchived: row.isArchived,
          lastActivityAt: row.lastActivityAt.toISOString(),
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        };
        yield {
          detail,
          index: {
            id: detail.id,
            userId: detail.userId,
            title: detail.title,
            folderId: detail.folderId,
            isArchived: detail.isArchived,
            isShared: detail.isShared,
            updatedAt: detail.updatedAt,
          },
        };
      }
      const last = rows[rows.length - 1];
      if (!last) return;
      cursor = { createdAt: last.createdAt, id: last.id };
    }
  }

  async *messages(conversationId: string) {
    let cursor: { createdAt: Date; id: string } | null = null;
    for (;;) {
      const rows = await this.page((tx) =>
        tx.message.findMany({
          where: {
            conversationId,
            conversation: { organizationId: this.organizationId },
            ...(cursor
              ? {
                  OR: [
                    { createdAt: { gt: cursor.createdAt } },
                    {
                      createdAt: cursor.createdAt,
                      id: { gt: cursor.id },
                    },
                  ],
                }
              : {}),
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take: PAGE,
          select: {
            id: true,
            parentId: true,
            role: true,
            content: true,
            metadata: true,
            promptTokens: true,
            completionTokens: true,
            createdAt: true,
            attachments: { select: { fileId: true } },
          },
        }),
      );
      if (rows.length === 0) return;
      for (const row of rows) {
        yield {
          id: row.id,
          parentId: row.parentId,
          role: row.role,
          content: row.content,
          metadata: safeMessageMetadata(row.metadata),
          promptTokens: row.promptTokens,
          completionTokens: row.completionTokens,
          createdAt: row.createdAt.toISOString(),
          attachmentFileIds: row.attachments.map((item) => item.fileId),
        };
      }
      const last = rows[rows.length - 1];
      if (!last) return;
      cursor = { createdAt: last.createdAt, id: last.id };
    }
  }

  memories() {
    return this.pages(async (cursor) => {
      const rows = await this.page((tx) =>
        tx.memory.findMany({
          where: {
            organizationId: this.organizationId,
            scope: MemoryScope.ORGANIZATION,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: PAGE,
          select: {
            id: true,
            userId: true,
            scope: true,
            title: true,
            content: true,
            enabled: true,
            createdAt: true,
            updatedAt: true,
          },
        }),
      );
      return {
        cursor: rows.at(-1)?.id ?? null,
        values: rows.map((row) => ({
          id: row.id,
          userId: row.userId,
          scope: row.scope,
          title: row.title,
          content: row.content,
          enabled: row.enabled,
          createdAt: row.createdAt.toISOString(),
          updatedAt: row.updatedAt.toISOString(),
        })),
      };
    });
  }

  async *files(): AsyncIterable<ExportFileRecord> {
    let cursor: string | null = null;
    for (;;) {
      const rows = await this.page((tx) =>
        tx.storedFile.findMany({
          where: {
            organizationId: this.organizationId,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: PAGE,
          select: {
            id: true,
            filename: true,
            mimeType: true,
            detectedMimeType: true,
            sizeBytes: true,
            processingStatus: true,
            uploadedById: true,
            createdAt: true,
          },
        }),
      );
      if (rows.length === 0) return;
      for (const row of rows) {
        yield {
          id: row.id,
          filename: row.filename,
          mimeType: row.mimeType,
          detectedMimeType: row.detectedMimeType,
          sizeBytes: row.sizeBytes,
          createdAt: row.createdAt.toISOString(),
          processingStatus: row.processingStatus,
          uploadedById: row.uploadedById,
          includeBytes: row.processingStatus === FileProcessingStatus.READY,
        };
      }
      cursor = rows[rows.length - 1]?.id ?? null;
      if (!cursor) return;
    }
  }

  async openFile(fileId: string): Promise<Readable> {
    const file = await this.page((tx) =>
      tx.storedFile.findFirst({
        where: {
          id: fileId,
          organizationId: this.organizationId,
          processingStatus: FileProcessingStatus.READY,
        },
        select: { storageKey: true },
      }),
    );
    if (!file) throw new ExportFailure('source_file_missing');
    assertOwnedFileKey(file.storageKey, this.organizationId);
    try {
      return await this.storage.openRead(file.storageKey);
    } catch (error) {
      const code = (error as { code?: string; name?: string }).code;
      const name = (error as { name?: string }).name;
      if (code === 'ENOENT' || name === 'NoSuchKey' || name === 'NotFound') {
        throw new ExportFailure('source_file_missing');
      }
      throw new ExportFailure('source_file_unreadable');
    }
  }

  async usageSummary() {
    const organization = await this.page((tx) =>
      tx.organization.findUnique({
        where: { id: this.organizationId },
        select: {
          monthlySpendLimitCents: true,
          monthlySpendUsedCents: true,
          monthlyTokenLimit: true,
          monthlyTokensUsed: true,
          usagePeriodStartedAt: true,
        },
      }),
    );
    const totals = await this.page((tx) =>
      tx.usageLog.aggregate({
        where: { organizationId: this.organizationId },
        _sum: {
          promptTokens: true,
          completionTokens: true,
          estimatedCostCents: true,
        },
        _count: { _all: true },
      }),
    );
    return {
      usagePeriodStartedAt:
        organization?.usagePeriodStartedAt.toISOString() ?? null,
      monthlySpendLimitCents: organization?.monthlySpendLimitCents ?? null,
      monthlySpendUsedCents: organization?.monthlySpendUsedCents ?? 0,
      monthlyTokenLimit: organization?.monthlyTokenLimit ?? null,
      monthlyTokensUsed: organization?.monthlyTokensUsed ?? 0,
      logCount: totals._count._all,
      promptTokens: totals._sum.promptTokens ?? 0,
      completionTokens: totals._sum.completionTokens ?? 0,
      estimatedCostCents: totals._sum.estimatedCostCents ?? 0,
    };
  }

  usageLogs() {
    return this.pages(async (cursor) => {
      const rows = await this.page((tx) =>
        tx.usageLog.findMany({
          where: {
            organizationId: this.organizationId,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: PAGE,
          select: {
            id: true,
            userId: true,
            conversationId: true,
            provider: true,
            model: true,
            promptTokens: true,
            completionTokens: true,
            estimatedCostCents: true,
            createdAt: true,
          },
        }),
      );
      return {
        cursor: rows.at(-1)?.id ?? null,
        values: rows.map((row) => ({
          id: row.id,
          userId: row.userId,
          conversationId: row.conversationId,
          provider: row.provider,
          model: row.model,
          promptTokens: row.promptTokens,
          completionTokens: row.completionTokens,
          estimatedCostCents: row.estimatedCostCents,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    });
  }

  auditLogs() {
    return this.pages(async (cursor) => {
      const rows = await this.page((tx) =>
        tx.auditLog.findMany({
          where: {
            organizationId: this.organizationId,
            ...(cursor ? { id: { gt: cursor } } : {}),
          },
          orderBy: { id: 'asc' },
          take: PAGE,
          select: {
            id: true,
            actorId: true,
            action: true,
            details: true,
            createdAt: true,
          },
        }),
      );
      return {
        cursor: rows.at(-1)?.id ?? null,
        values: rows.map((row) => ({
          id: row.id,
          actorId: row.actorId,
          action: row.action,
          details: sanitizeDetails(row.details),
          createdAt: row.createdAt.toISOString(),
        })),
      };
    });
  }

  private page<T>(
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.withTenant(this.organizationId, operation);
  }

  private async *pages<T>(
    load: (
      cursor: string | null,
    ) => Promise<{ cursor: string | null; values: T[] }>,
  ): AsyncIterable<T> {
    let cursor: string | null = null;
    for (;;) {
      const page = await load(cursor);
      for (const value of page.values) yield value;
      if (!page.cursor || page.values.length < PAGE) return;
      cursor = page.cursor;
    }
  }
}

function safeMessageMetadata(metadata: Prisma.JsonValue | null) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return null;
  }
  const record = metadata as Record<string, Prisma.JsonValue>;
  const safe: Record<string, unknown> = {};
  if (record.feedback === 'up' || record.feedback === 'down') {
    safe.feedback = record.feedback;
  }
  if (record.compareSlot === 0 || record.compareSlot === 1) {
    safe.compareSlot = record.compareSlot;
  }
  if (record.compareWinner === true) safe.compareWinner = true;
  if (record.compareMerged === true) safe.compareMerged = true;
  return safe;
}

export function sanitizeDetails(value: Prisma.JsonValue | null): unknown {
  if (Array.isArray(value)) return value.map((item) => sanitizeDetails(item));
  if (!value || typeof value !== 'object') return value;
  const output: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) continue;
    output[key] = sanitizeDetails(entry as Prisma.JsonValue);
  }
  return output;
}
