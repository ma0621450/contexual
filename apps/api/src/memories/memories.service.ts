import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MemoryScope, MembershipRole } from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { getActiveMembership } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { getPlanLimits } from '../organizations/plan-limits';
import { ClientAccessService } from '../clients/client-access.service';
import { UsersService } from '../users/users.service';

@Injectable()
export class MemoriesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly usersService: UsersService,
    private readonly clientAccess: ClientAccessService,
  ) {}

  async list(organizationId: string, userId: string) {
    const context = await this.clientAccess.captureForUser(organizationId, userId);
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.memory.findMany({
        where: context.clientId
          ? {
              organizationId,
              scope: MemoryScope.CLIENT,
              clientId: context.clientId,
            }
          : {
              organizationId,
              clientId: null,
              OR: [{ scope: MemoryScope.ORGANIZATION }, { userId }],
            },
        orderBy: [{ scope: 'asc' }, { updatedAt: 'desc' }],
      }),
    );
  }

  getPreferences(userId: string) {
    return this.usersService.getMemoryPreferences(userId);
  }

  updatePreferences(
    userId: string,
    input: {
      generateMemoryFromChats?: boolean;
      includeSensitiveTopicsInMemory?: boolean;
    },
  ) {
    if (
      input.generateMemoryFromChats === undefined &&
      input.includeSensitiveTopicsInMemory === undefined
    ) {
      throw new BadRequestException('No preference changes provided');
    }
    return this.usersService.updateMemoryPreferences(userId, input);
  }

  async getPromptMemories(
    organizationId: string,
    userId: string,
    clientId: string | null = null,
  ) {
    const select = { title: true, content: true, scope: true } as const;
    return this.prisma.withTenant(organizationId, async (tx) => {
      const [clientMemories, organizationMemories, userMemories] =
        await Promise.all([
          clientId
            ? tx.memory.findMany({
                where: {
                  organizationId,
                  enabled: true,
                  scope: MemoryScope.CLIENT,
                  clientId,
                },
                select,
                orderBy: { updatedAt: 'desc' },
                take: 50,
              })
            : Promise.resolve([]),
          tx.memory.findMany({
            where: {
              organizationId,
              enabled: true,
              scope: MemoryScope.ORGANIZATION,
              clientId: null,
            },
            select,
            orderBy: { updatedAt: 'desc' },
            take: 50,
          }),
          clientId
            ? Promise.resolve([])
            : tx.memory.findMany({
                where: {
                  organizationId,
                  enabled: true,
                  scope: MemoryScope.USER,
                  userId,
                  clientId: null,
                },
                select,
                orderBy: { updatedAt: 'desc' },
                take: 50,
              }),
        ]);
      return [...clientMemories, ...organizationMemories, ...userMemories].slice(
        0,
        50,
      );
    });
  }

  async create(
    organizationId: string,
    user: AuthUser,
    input: { title: string; content: string; scope: MemoryScope },
  ) {
    const context = await this.clientAccess.captureForUser(organizationId, user.id);
    this.clientAccess.assertWritable(context);
    const scope = context.clientId ? MemoryScope.CLIENT : input.scope;
    if (scope === MemoryScope.CLIENT && !context.clientId) {
      throw new BadRequestException('Client memories require an active client');
    }
    this.assertScopeAllowed(user, scope);

    const memory = await this.prisma.withTenant(organizationId, async (tx) => {
      const [organization, memoryCount] = await Promise.all([
        tx.organization.findUnique({
          where: { id: organizationId },
          select: { planTier: true },
        }),
        tx.memory.count({ where: { organizationId } }),
      ]);
      if (
        !organization ||
        memoryCount >= getPlanLimits(organization.planTier).maxMemories
      ) {
        throw new ForbiddenException(
          'This organization has reached its plan memory limit',
        );
      }
      return tx.memory.create({
        data: {
          organizationId,
          userId: scope === MemoryScope.USER ? user.id : null,
          scope,
          clientId: context.clientId,
          title: input.title,
          content: input.content,
        },
      });
    });

    await this.auditService.record({
      organizationId,
      actorId: user.id,
      action: 'memory.created',
      details: { memoryId: memory.id, scope: memory.scope },
    });

    return memory;
  }

  async update(
    organizationId: string,
    user: AuthUser,
    memoryId: string,
    input: { title?: string; content?: string; enabled?: boolean },
  ) {
    const memory = await this.getAuthorizedMemory(
      organizationId,
      user,
      memoryId,
    );
    const context = await this.clientAccess.captureForUser(organizationId, user.id);
    if (memory.clientId) this.clientAccess.assertWritable(context);

    const updated = await this.prisma.withTenant(organizationId, (tx) =>
      tx.memory.update({
        where: { id: memory.id, organizationId },
        data: input,
      }),
    );

    await this.auditService.record({
      organizationId,
      actorId: user.id,
      action: 'memory.updated',
      details: { memoryId, scope: memory.scope },
    });

    return updated;
  }

  async remove(organizationId: string, user: AuthUser, memoryId: string) {
    const memory = await this.getAuthorizedMemory(
      organizationId,
      user,
      memoryId,
    );
    const context = await this.clientAccess.captureForUser(organizationId, user.id);
    if (memory.clientId) this.clientAccess.assertWritable(context);

    await this.prisma.withTenant(organizationId, (tx) =>
      tx.memory.delete({
        where: { id: memory.id, organizationId },
      }),
    );
    await this.auditService.record({
      organizationId,
      actorId: user.id,
      action: 'memory.deleted',
      details: { memoryId, scope: memory.scope },
    });

    return { ok: true };
  }

  private async getAuthorizedMemory(
    organizationId: string,
    user: AuthUser,
    memoryId: string,
  ) {
    const memory = await this.prisma.withTenant(organizationId, (tx) =>
      tx.memory.findFirst({
        where: { id: memoryId, organizationId },
      }),
    );

    if (!memory) {
      throw new NotFoundException('Memory not found');
    }

    if (memory.scope === MemoryScope.USER && memory.userId !== user.id) {
      throw new NotFoundException('Memory not found');
    }
    if (memory.scope === MemoryScope.CLIENT) {
      if (!memory.clientId) throw new NotFoundException('Memory not found');
      const membership = getActiveMembership(user);
      if (!membership) throw new NotFoundException('Memory not found');
      await this.clientAccess.requireClient(
        organizationId,
        { userId: user.id, orgRole: membership.role },
        memory.clientId,
        'view',
      );
    }

    this.assertScopeAllowed(user, memory.scope);
    return memory;
  }

  private assertScopeAllowed(user: AuthUser, scope: MemoryScope) {
    if (
      scope === MemoryScope.ORGANIZATION &&
      getActiveMembership(user)?.role !== MembershipRole.ADMIN
    ) {
      throw new ForbiddenException(
        'Only organization admins can manage organization memories',
      );
    }
  }
}
