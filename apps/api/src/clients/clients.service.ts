import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ClientAssignmentRole,
  ClientWorkspaceStatus,
  MembershipRole,
  Prisma,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { getActiveMembership } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { assertAssignmentChange } from './assignment-rules';
import { ClientAccessService } from './client-access.service';

const clientSelect = {
  id: true,
  name: true,
  description: true,
  referenceCode: true,
  status: true,
  createdAt: true,
  updatedAt: true,
} as const;

@Injectable()
export class ClientsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ClientAccessService,
    private readonly audit: AuditService,
  ) {}

  async list(
    organizationId: string,
    user: AuthUser,
    query?: { q?: string; status?: ClientWorkspaceStatus },
  ) {
    const actor = this.actor(user);
    const search = query?.q?.trim();
    const where: Prisma.ClientWorkspaceWhereInput = {
      organizationId,
      ...(query?.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { referenceCode: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    if (actor.orgRole !== MembershipRole.ADMIN) {
      const organization = await this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: { clientAccessMode: true },
      });
      if (organization?.clientAccessMode !== 'SHARED') {
        where.assignments = { some: { userId: user.id } };
      }
    }
    return this.prisma.withTenant(organizationId, (tx) =>
      tx.clientWorkspace.findMany({
        where,
        select: clientSelect,
        orderBy: { name: 'asc' },
      }),
    );
  }

  async create(
    organizationId: string,
    user: AuthUser,
    input: { name: string; description?: string; referenceCode?: string },
  ) {
    this.requireOrgAdmin(user);
    const referenceCode = this.cleanReference(input.referenceCode);
    try {
      const client = await this.prisma.withTenant(organizationId, async (tx) => {
        const created = await tx.clientWorkspace.create({
          data: {
            organizationId,
            name: input.name.trim(),
            description: input.description?.trim() || null,
            referenceCode,
            createdById: user.id,
            assignments: {
              create: {
                userId: user.id,
                role: ClientAssignmentRole.MANAGER,
                assignedById: user.id,
              },
            },
            brandKit: { create: {} },
            modelPolicy: { create: { allowedModelIds: [] } },
            budget: { create: {} },
          },
          select: clientSelect,
        });
        return created;
      });
      await this.audit.record({
        organizationId,
        actorId: user.id,
        action: 'client.created',
        details: { clientId: client.id },
      });
      return client;
    } catch (error) {
      if (this.isUnique(error)) {
        throw new ConflictException('That client reference is already in use');
      }
      throw error;
    }
  }

  async get(organizationId: string, user: AuthUser, clientId: string) {
    await this.access.requireClient(
      organizationId,
      this.actor(user),
      clientId,
      'view',
    );
    const client = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientWorkspace.findFirst({
        where: { id: clientId, organizationId },
        select: {
          ...clientSelect,
          assignments: {
            select: {
              userId: true,
              role: true,
              user: { select: { name: true, email: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      }),
    );
    if (!client) throw new NotFoundException('Client not found');
    return client;
  }

  async update(
    organizationId: string,
    user: AuthUser,
    clientId: string,
    input: { name?: string; description?: string | null; referenceCode?: string | null },
  ) {
    const context = await this.access.requireClient(
      organizationId,
      this.actor(user),
      clientId,
      'manage',
    );
    this.access.assertWritable(context);
    try {
      const client = await this.prisma.withTenant(organizationId, (tx) =>
        tx.clientWorkspace.update({
          where: { id: clientId },
          data: {
            ...(input.name !== undefined ? { name: input.name.trim() } : {}),
            ...(input.description !== undefined
              ? { description: input.description?.trim() || null }
              : {}),
            ...(input.referenceCode !== undefined
              ? { referenceCode: this.cleanReference(input.referenceCode) }
              : {}),
          },
          select: clientSelect,
        }),
      );
      await this.audit.record({
        organizationId,
        actorId: user.id,
        action: 'client.updated',
        details: { clientId },
      });
      return client;
    } catch (error) {
      if (this.isUnique(error)) {
        throw new ConflictException('That client reference is already in use');
      }
      throw error;
    }
  }

  async archive(organizationId: string, user: AuthUser, clientId: string) {
    await this.access.requireClient(
      organizationId,
      this.actor(user),
      clientId,
      'manage',
    );
    const client = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientWorkspace.update({
        where: { id: clientId },
        data: { status: ClientWorkspaceStatus.ARCHIVED },
        select: clientSelect,
      }),
    );
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'client.archived',
      details: { clientId },
    });
    return client;
  }

  async restore(organizationId: string, user: AuthUser, clientId: string) {
    await this.access.requireClient(
      organizationId,
      this.actor(user),
      clientId,
      'manage',
    );
    const client = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientWorkspace.update({
        where: { id: clientId },
        data: { status: ClientWorkspaceStatus.ACTIVE },
        select: clientSelect,
      }),
    );
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'client.restored',
      details: { clientId },
    });
    return client;
  }

  async setActive(
    organizationId: string,
    user: AuthUser,
    clientId: string | null,
  ) {
    if (clientId) {
      await this.access.requireClient(
        organizationId,
        this.actor(user),
        clientId,
        'view',
      );
    }
    await this.prisma.membership.update({
      where: {
        userId_organizationId: { userId: user.id, organizationId },
      },
      data: { activeClientId: clientId },
    });
    return { activeClientId: clientId };
  }

  async assign(
    organizationId: string,
    user: AuthUser,
    clientId: string,
    input: { userId: string; role: ClientAssignmentRole },
  ) {
    const actor = this.actor(user);
    const access = await this.access.resolveRole(organizationId, actor, clientId);
    const client = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientWorkspace.findFirst({
        where: { id: clientId, organizationId },
        select: { id: true },
      }),
    );
    if (!client || !access) throw new NotFoundException('Client not found');
    const existing = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientAssignment.findUnique({
        where: { clientId_userId: { clientId, userId: input.userId } },
        select: { role: true },
      }),
    );
    assertAssignmentChange({
      actorIsOrgAdmin: actor.orgRole === MembershipRole.ADMIN,
      actorIsClientManager: Boolean(access.canManage),
      existingRole: existing?.role ?? null,
      nextRole: input.role,
    });
    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_organizationId: {
          userId: input.userId,
          organizationId,
        },
      },
      select: { suspended: true },
    });
    if (!membership) {
      throw new NotFoundException('That person is not a member of this organization');
    }
    if (membership.suspended) {
      throw new ForbiddenException('Suspended members cannot be assigned to a client');
    }
    const assignment = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientAssignment.upsert({
        where: { clientId_userId: { clientId, userId: input.userId } },
        create: {
          organizationId,
          clientId,
          userId: input.userId,
          role: input.role,
          assignedById: user.id,
        },
        update: { role: input.role, assignedById: user.id },
        select: { userId: true, role: true },
      }),
    );
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'client.assignment_changed',
      details: { clientId, userId: input.userId, role: input.role },
    });
    return assignment;
  }

  async unassign(
    organizationId: string,
    user: AuthUser,
    clientId: string,
    targetUserId: string,
  ) {
    const actor = this.actor(user);
    const access = await this.access.resolveRole(organizationId, actor, clientId);
    if (!access) throw new NotFoundException('Client not found');
    const existing = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientAssignment.findUnique({
        where: { clientId_userId: { clientId, userId: targetUserId } },
        select: { role: true },
      }),
    );
    if (!existing) throw new NotFoundException('Assignment not found');
    assertAssignmentChange({
      actorIsOrgAdmin: actor.orgRole === MembershipRole.ADMIN,
      actorIsClientManager: Boolean(access.canManage),
      existingRole: existing.role,
      nextRole: null,
    });
    await this.prisma.withTenant(organizationId, async (tx) => {
      await tx.clientAssignment.delete({
        where: { clientId_userId: { clientId, userId: targetUserId } },
      });
      await tx.membership.updateMany({
        where: { organizationId, userId: targetUserId, activeClientId: clientId },
        data: { activeClientId: null },
      });
    });
    await this.audit.record({
      organizationId,
      actorId: user.id,
      action: 'client.assignment_changed',
      details: { clientId, userId: targetUserId, role: null },
    });
    return { ok: true };
  }

  private actor(user: AuthUser) {
    const membership = getActiveMembership(user);
    if (!membership) {
      throw new ForbiddenException(
        'You do not have active access to this organization',
      );
    }
    return { userId: user.id, orgRole: membership.role };
  }

  private requireOrgAdmin(user: AuthUser) {
    if (this.actor(user).orgRole !== MembershipRole.ADMIN) {
      throw new ForbiddenException('Only an organization admin can create a client');
    }
  }

  private cleanReference(value: string | null | undefined) {
    const trimmed = value?.trim();
    if (!trimmed) return null;
    if (trimmed.length > 64) {
      throw new BadRequestException('Client reference must be 64 characters or fewer');
    }
    return trimmed;
  }

  private isUnique(error: unknown) {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    );
  }
}
