import { randomUUID } from 'crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  FileProcessingJobStatus,
  FileProcessingStatus,
  FileVisibility,
  MembershipRole,
  type Prisma,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { getActiveMembership } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { getPlanLimits } from '../organizations/plan-limits';
import { ClientAccessService } from '../clients/client-access.service';
import { sniffFileContent } from './content-sniffer';
import { StorageService } from './storage.service';

const fileListSelect = {
  id: true,
  filename: true,
  mimeType: true,
  detectedMimeType: true,
  sizeBytes: true,
  processingStatus: true,
  scanBypassed: true,
  failureCode: true,
  failureMessage: true,
  uploadedById: true,
  visibility: true,
  ownerUserId: true,
  sourceConnectionId: true,
  uploadedBy: {
    select: {
      name: true,
      email: true,
    },
  },
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class FilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly clientAccess: ClientAccessService,
  ) {}

  /** Org-shared files plus the caller's private (USER) files. */
  visibleToUserWhere(
    organizationId: string,
    userId: string,
    clientId: string | null = null,
  ): Prisma.StoredFileWhereInput {
    return {
      organizationId,
      clientId,
      OR: [
        { visibility: FileVisibility.ORGANIZATION },
        { visibility: FileVisibility.USER, ownerUserId: userId },
      ],
    };
  }

  async list(organizationId: string, userId: string) {
    const context = await this.clientAccess.captureForUser(organizationId, userId);
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.storedFile.findMany({
        where: this.visibleToUserWhere(organizationId, userId, context.clientId),
        select: fileListSelect,
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    );
  }

  async createUpload(
    organizationId: string,
    userId: string,
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
    options?: {
      visibility?: FileVisibility;
      ownerUserId?: string | null;
      sourceConnectionId?: string | null;
      /** Replace an existing StoredFile row (connector re-sync). */
      replaceFileId?: string;
      /** When set, the file is stored on this client. Null is the organization library. */
      clientId?: string | null;
      /** User uploads follow the active client and are refused while it is archived. */
      bindActiveClient?: boolean;
    },
  ) {
    const sizeBytes = file.buffer.length;
    const sniffed = sniffFileContent(file.buffer);
    if (!sniffed) {
      throw new BadRequestException(
        'Unsupported file content. Upload PNG, JPEG, GIF, WEBP, TXT, Markdown, CSV, JSON, PDF, or DOCX files.',
      );
    }
    const visibility = options?.visibility ?? FileVisibility.ORGANIZATION;
    const ownerUserId =
      visibility === FileVisibility.USER
        ? (options?.ownerUserId ?? userId)
        : null;
    if (visibility === FileVisibility.USER && !ownerUserId) {
      throw new BadRequestException('Private files require an owner');
    }
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { planTier: true },
    });
    if (!organization) throw new NotFoundException('Organization not found');
    const limits = getPlanLimits(organization.planTier);
    const maxFileBytes = limits.maxFileBytes;
    if (sizeBytes <= 0 || sizeBytes > maxFileBytes) {
      throw new BadRequestException(
        `File exceeds this plan's ${Math.floor(maxFileBytes / 1_000_000)} MB limit`,
      );
    }
    let clientId = options?.clientId ?? null;
    if (options?.bindActiveClient) {
      const context = await this.clientAccess.captureForUser(organizationId, userId);
      this.clientAccess.assertWritable(context);
      clientId = context.clientId;
    }
    const objectId = randomUUID();
    const storageKey = clientId
      ? await this.storage.putClientQuarantine(
          organizationId,
          clientId,
          objectId,
          file.buffer,
          sniffed.mimeType,
        )
      : await this.storage.putQuarantine(
          organizationId,
          objectId,
          file.buffer,
          sniffed.mimeType,
        );

    try {
      return await this.prisma.withTenant(organizationId, async (tx) => {
        let releasedBytes = 0n;
        let releasedCount = 0;
        if (options?.replaceFileId) {
          const existing = await tx.storedFile.findFirst({
            where: { id: options.replaceFileId, organizationId },
            select: { id: true, sizeBytes: true, storageKey: true },
          });
          if (existing) {
            releasedBytes = BigInt(existing.sizeBytes);
            releasedCount = 1;
            await tx.storedFile.delete({ where: { id: existing.id } });
            await this.storage.remove(existing.storageKey).catch(() => undefined);
          }
        }

        const quotaReserved = await tx.$executeRaw`
          UPDATE "Organization"
          SET "storageBytesUsed" = "storageBytesUsed" - ${releasedBytes} + ${BigInt(sizeBytes)},
              "storedFileCount" = "storedFileCount" - ${releasedCount} + 1
          WHERE "id" = ${organizationId}
            AND "storageBytesUsed" - ${releasedBytes} + ${BigInt(sizeBytes)} <= ${BigInt(limits.maxStorageBytes)}
            AND "storedFileCount" - ${releasedCount} + 1 <= ${limits.maxStoredFiles}
            AND "storageBytesUsed" - ${releasedBytes} + ${BigInt(sizeBytes)} >= 0
            AND "storedFileCount" - ${releasedCount} + 1 >= 0
        `;
        if (quotaReserved !== 1) {
          throw new ForbiddenException(
            'This organization has reached its file storage quota',
          );
        }
        return tx.storedFile.create({
          data: {
            organizationId,
            uploadedById: userId,
            filename: file.originalname.slice(0, 255),
            mimeType: sniffed.mimeType,
            detectedMimeType: sniffed.mimeType,
            sizeBytes,
            storageKey,
            sha256: sniffed.sha256,
            processingStatus: FileProcessingStatus.PENDING_SCAN,
            visibility,
            ownerUserId,
            sourceConnectionId: options?.sourceConnectionId ?? null,
            clientId,
            processingJob: {
              create: {
                organizationId,
                status: FileProcessingJobStatus.PENDING,
              },
            },
          },
          select: fileListSelect,
        });
      });
    } catch (error) {
      await this.storage.remove(storageKey).catch(() => undefined);
      throw error;
    }
  }

  createText(
    organizationId: string,
    userId: string,
    filename: string,
    content: string,
  ) {
    const normalizedFilename = filename.toLowerCase().endsWith('.txt')
      ? filename
      : `${filename}.txt`;
    const body = Buffer.from(content, 'utf8');
    return this.createUpload(
      organizationId,
      userId,
      {
        originalname: normalizedFilename,
        mimetype: 'text/plain',
        size: body.length,
        buffer: body,
      },
      { bindActiveClient: true },
    );
  }

  async getFile(organizationId: string, userId: string, fileId: string) {
    const context = await this.clientAccess.captureForUser(organizationId, userId);
    const file = await this.prisma.withTenant(organizationId, (tx) =>
      tx.storedFile.findFirst({
        where: {
          id: fileId,
          ...this.visibleToUserWhere(organizationId, userId, context.clientId),
        },
      }),
    );
    if (!file) throw new NotFoundException('File not found');
    return file;
  }

  async getDetail(organizationId: string, userId: string, fileId: string) {
    const context = await this.clientAccess.captureForUser(organizationId, userId);
    const file = await this.prisma.withTenant(organizationId, (tx) =>
      tx.storedFile.findFirst({
        where: {
          id: fileId,
          ...this.visibleToUserWhere(organizationId, userId, context.clientId),
        },
        select: {
          ...fileListSelect,
          scanStartedAt: true,
          scannedAt: true,
          extractionStartedAt: true,
          extractedAt: true,
        },
      }),
    );
    if (!file) throw new NotFoundException('File not found');
    return file;
  }

  async download(organizationId: string, userId: string, fileId: string) {
    const file = await this.getFile(organizationId, userId, fileId);
    if (file.processingStatus !== FileProcessingStatus.READY) {
      throw new ConflictException('File processing is not complete');
    }
    return { file, body: await this.storage.get(file.storageKey) };
  }

  async remove(organizationId: string, user: AuthUser, fileId: string) {
    const file = await this.getFile(organizationId, user.id, fileId);
    const isAdmin = getActiveMembership(user)?.role === MembershipRole.ADMIN;
    const isUploader = file.uploadedById === user.id;
    const isPrivateOwner =
      file.visibility === FileVisibility.USER && file.ownerUserId === user.id;
    if (!isUploader && !isAdmin && !isPrivateOwner) {
      throw new ForbiddenException('You cannot delete this file');
    }

    await this.prisma.withTenant(organizationId, async (tx) => {
      await tx.storedFile.delete({
        where: { id: file.id, organizationId },
      });
      await tx.$executeRaw`
        UPDATE "Organization"
        SET "storageBytesUsed" = GREATEST(0, "storageBytesUsed" - ${BigInt(file.sizeBytes)}),
            "storedFileCount" = GREATEST(0, "storedFileCount" - 1)
        WHERE "id" = ${organizationId}
      `;
    });
    await this.storage.remove(file.storageKey).catch(() => undefined);
    return { ok: true };
  }

  async getAttachments(
    organizationId: string,
    userId: string,
    fileIds: string[],
    clientId: string | null = null,
  ) {
    if (fileIds.length === 0) return [];
    const uniqueIds = [...new Set(fileIds)];
    const files = await this.prisma.withTenant(organizationId, (tx) =>
      tx.storedFile.findMany({
        where: {
          ...this.visibleToUserWhere(organizationId, userId, clientId),
          id: { in: uniqueIds },
          processingStatus: FileProcessingStatus.READY,
        },
      }),
    );
    if (files.length !== uniqueIds.length) {
      const any = await this.prisma.withTenant(organizationId, (tx) =>
        tx.storedFile.findMany({
          where: { organizationId, id: { in: uniqueIds } },
          select: { clientId: true },
        }),
      );
      if (any.some((file) => (file.clientId ?? null) !== clientId)) {
        throw new NotFoundException('File not found');
      }
      throw new ConflictException(
        'One or more attachments are unavailable or still processing',
      );
    }
    return files;
  }

  async searchWorkspaceFiles(
    organizationId: string,
    userId: string,
    query: string,
    limit = 5,
    scopeFileIds?: string[],
    embeddingApiKey?: string,
    clientId: string | null = null,
  ) {
    const terms = query
      .toLowerCase()
      .split(/\s+/)
      .map((term) => term.replace(/[^\w.-]/g, ''))
      .filter((term) => term.length > 2)
      .slice(0, 6);
    if (terms.length === 0) return [];

    const files = await this.prisma.withTenant(organizationId, (tx) =>
      tx.storedFile.findMany({
        where: {
          ...this.visibleToUserWhere(organizationId, userId, clientId),
          processingStatus: FileProcessingStatus.READY,
          extractedText: { not: null },
          ...(scopeFileIds?.length ? { id: { in: scopeFileIds } } : {}),
        },
        select: {
          id: true,
          filename: true,
          extractedText: true,
          embedding: true,
        },
        orderBy: { updatedAt: 'desc' },
        take: scopeFileIds?.length ? scopeFileIds.length : 80,
      }),
    );

    const queryVector = embeddingApiKey
      ? await embedText(query, embeddingApiKey)
      : null;

    const ranked = await Promise.all(
      files.map(async (file) => {
        const text = file.extractedText ?? '';
        const lower = text.toLowerCase();
        let score = terms.reduce((total, term) => {
          const filenameHits = file.filename.toLowerCase().includes(term)
            ? 8
            : 0;
          const occurrences = lower.split(term).length - 1;
          return total + filenameHits + Math.min(occurrences, 12);
        }, 0);

        let vector = asNumberArray(file.embedding);
        if (queryVector && embeddingApiKey && vector.length === 0 && text) {
          vector = await embedText(text.slice(0, 8000), embeddingApiKey);
          if (vector.length) {
            await this.prisma.storedFile.update({
              where: { id: file.id },
              data: { embedding: vector },
            });
          }
        }
        if (queryVector && vector.length) {
          score += cosineSimilarity(queryVector, vector) * 40;
        }
        if (score <= 0) return null;

        const anchor = terms.find((term) => lower.includes(term)) ?? terms[0]!;
        const index = Math.max(0, lower.indexOf(anchor));
        const snippetStart = Math.max(0, index - 60);

        return {
          id: file.id,
          filename: file.filename,
          score,
          snippet: text.slice(snippetStart, snippetStart + 220).trim(),
          excerpt: text.slice(0, 2400),
        };
      }),
    );

    return ranked
      .filter((item): item is NonNullable<typeof item> => Boolean(item))
      .sort((left, right) => right.score - left.score)
      .slice(0, limit);
  }
}

function asNumberArray(value: unknown): number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number')
    ? value
    : [];
}

function cosineSimilarity(left: number[], right: number[]) {
  const size = Math.min(left.length, right.length);
  if (size === 0) return 0;
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let index = 0; index < size; index += 1) {
    dot += left[index]! * right[index]!;
    leftNorm += left[index]! ** 2;
    rightNorm += right[index]! ** 2;
  }
  const denom = Math.sqrt(leftNorm) * Math.sqrt(rightNorm);
  return denom === 0 ? 0 : dot / denom;
}

async function embedText(text: string, apiKey: string): Promise<number[]> {
  const trimmed = text.replace(/\s+/g, ' ').trim().slice(0, 8000);
  if (!trimmed) return [];
  try {
    const response = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: 'text-embedding-3-small',
        input: trimmed,
      }),
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return [];
    const body = (await response.json()) as {
      data?: { embedding?: number[] }[];
    };
    return body.data?.[0]?.embedding ?? [];
  } catch {
    return [];
  }
}
