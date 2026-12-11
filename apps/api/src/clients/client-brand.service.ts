import { BadRequestException, Injectable } from '@nestjs/common';
import { ClientAssetKind, FileVisibility } from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { getActiveMembership } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { FilesService } from '../files/files.service';
import { ClientAccessService } from './client-access.service';
import { brandBlock, type BrandPromptFields } from './prompt-policy';

const HEX = /^#[0-9A-Fa-f]{6}$/;

@Injectable()
export class ClientBrandService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ClientAccessService,
    private readonly files: FilesService,
    private readonly audit: AuditService,
  ) {}

  async get(organizationId: string, user: AuthUser, clientId: string) {
    await this.view(organizationId, user, clientId);
    const [kit, assets] = await this.prisma.withTenant(organizationId, (tx) =>
      Promise.all([
        tx.clientBrandKit.findUnique({ where: { clientId } }),
        tx.clientAsset.findMany({
          where: { organizationId, clientId },
          select: {
            id: true,
            kind: true,
            file: { select: { id: true, filename: true, mimeType: true } },
          },
        }),
      ]),
    );
    return { kit, assets };
  }

  async blockFor(organizationId: string, clientId: string | null) {
    if (!clientId) return '';
    const kit = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientBrandKit.findFirst({
        where: { organizationId, clientId },
      }),
    );
    if (!kit) return '';
    return brandBlock(kit);
  }

  async update(
    organizationId: string,
    user: AuthUser,
    clientId: string,
    input: BrandPromptFields,
  ) {
    const context = await this.manage(organizationId, user, clientId);
    this.access.assertWritable(context);
    this.assertColor(input.primaryColor);
    this.assertColor(input.secondaryColor);
    const kit = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientBrandKit.upsert({
        where: { clientId },
        create: { organizationId, clientId, ...this.data(input) },
        update: this.data(input),
      }),
    );
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'client.updated',
      details: { clientId, area: 'brand' },
    });
    return kit;
  }

  async addAsset(
    organizationId: string,
    user: AuthUser,
    clientId: string,
    kind: ClientAssetKind,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
  ) {
    const context = await this.manage(organizationId, user, clientId);
    this.access.assertWritable(context);
    const stored = await this.files.createUpload(organizationId, user.id, file, {
      visibility: FileVisibility.ORGANIZATION,
      clientId,
    });
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.clientAsset.create({
        data: {
          organizationId,
          clientId,
          fileId: stored.id,
          kind,
        },
        select: { id: true, kind: true, fileId: true },
      }),
    );
  }

  private data(input: BrandPromptFields) {
    return {
      ...(input.displayName !== undefined
        ? { displayName: empty(input.displayName) }
        : {}),
      ...(input.website !== undefined ? { website: empty(input.website) } : {}),
      ...(input.description !== undefined
        ? { description: empty(input.description) }
        : {}),
      ...(input.primaryColor !== undefined
        ? { primaryColor: empty(input.primaryColor) }
        : {}),
      ...(input.secondaryColor !== undefined
        ? { secondaryColor: empty(input.secondaryColor) }
        : {}),
      ...(input.typeface !== undefined ? { typeface: empty(input.typeface) } : {}),
      ...(input.tone !== undefined ? { tone: empty(input.tone) } : {}),
      ...(input.writingStyle !== undefined
        ? { writingStyle: empty(input.writingStyle) }
        : {}),
      ...(input.preferredVocabulary !== undefined
        ? { preferredVocabulary: empty(input.preferredVocabulary) }
        : {}),
      ...(input.phrasesToAvoid !== undefined
        ? { phrasesToAvoid: empty(input.phrasesToAvoid) }
        : {}),
      ...(input.audience !== undefined ? { audience: empty(input.audience) } : {}),
      ...(input.customInstructions !== undefined
        ? { customInstructions: empty(input.customInstructions) }
        : {}),
      ...(input.goodExamples !== undefined
        ? { goodExamples: empty(input.goodExamples) }
        : {}),
    };
  }

  private assertColor(value: string | null | undefined) {
    if (value && !HEX.test(value)) {
      throw new BadRequestException('Colors must be hex values like #112233');
    }
  }

  private async view(organizationId: string, user: AuthUser, clientId: string) {
    const membership = getActiveMembership(user);
    if (!membership) {
      throw new BadRequestException('No active organization selected');
    }
    return this.access.requireClient(
      organizationId,
      { userId: user.id, orgRole: membership.role },
      clientId,
      'view',
    );
  }

  private async manage(organizationId: string, user: AuthUser, clientId: string) {
    const membership = getActiveMembership(user);
    if (!membership) {
      throw new BadRequestException('No active organization selected');
    }
    return this.access.requireClient(
      organizationId,
      { userId: user.id, orgRole: membership.role },
      clientId,
      'manage',
    );
  }
}

function empty(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}
