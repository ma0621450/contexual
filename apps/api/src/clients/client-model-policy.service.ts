import { BadRequestException, Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { getActiveMembership } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { getModel } from '../chat/model-catalog';
import { ClientAccessService } from './client-access.service';

@Injectable()
export class ClientModelPolicyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ClientAccessService,
    private readonly audit: AuditService,
  ) {}

  async get(organizationId: string, user: AuthUser, clientId: string) {
    await this.require(organizationId, user, clientId, 'view');
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.clientModelPolicy.findUnique({ where: { clientId } }),
    );
  }

  async update(
    organizationId: string,
    user: AuthUser,
    clientId: string,
    input: { allowedModelIds: string[]; defaultModel?: string | null },
  ) {
    const context = await this.require(organizationId, user, clientId, 'manage');
    this.access.assertWritable(context);
    const allowedModelIds = [...new Set(input.allowedModelIds.map((id) => id.trim()).filter(Boolean))];
    for (const modelId of allowedModelIds) {
      if (!getModel(modelId)) {
        throw new BadRequestException(`${modelId} is not a supported model`);
      }
    }
    const defaultModel = input.defaultModel?.trim() || null;
    if (defaultModel && !getModel(defaultModel)) {
      throw new BadRequestException(`${defaultModel} is not a supported model`);
    }
    if (defaultModel && allowedModelIds.length > 0 && !allowedModelIds.includes(defaultModel)) {
      throw new BadRequestException('The default model must be on the client allowlist');
    }
    const policy = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientModelPolicy.upsert({
        where: { clientId },
        create: { organizationId, clientId, allowedModelIds, defaultModel },
        update: { allowedModelIds, defaultModel },
      }),
    );
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'client.updated',
      details: { clientId, area: 'models' },
    });
    return policy;
  }

  async requestedModel(
    organizationId: string,
    clientId: string | null,
    requested?: string,
  ) {
    const explicit = requested?.trim();
    if (explicit || !clientId) return explicit;
    const policy = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientModelPolicy.findFirst({
        where: { organizationId, clientId },
        select: { defaultModel: true },
      }),
    );
    return policy?.defaultModel?.trim() || undefined;
  }

  async assertAllowed(
    organizationId: string,
    clientId: string | null,
    model: string,
  ) {
    if (!clientId) return;
    const policy = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientModelPolicy.findFirst({
        where: { organizationId, clientId },
        select: { allowedModelIds: true },
      }),
    );
    const allowlist = policy?.allowedModelIds ?? [];
    if (allowlist.length > 0 && !allowlist.includes(model)) {
      throw new BadRequestException(
        'That model is not allowed for this client.',
      );
    }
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
