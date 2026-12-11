import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ClientAccessMode,
  ClientAssignmentRole,
  ClientWorkspaceStatus,
  MembershipRole,
} from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';

export type ClientCapability = 'view' | 'contribute' | 'manage';

export type ClientContext = {
  organizationId: string;
  clientId: string | null;
  status: ClientWorkspaceStatus | null;
  canContribute: boolean;
  canManage: boolean;
};

type Actor = {
  userId: string;
  orgRole: MembershipRole;
};

@Injectable()
export class ClientAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async captureForUser(
    organizationId: string,
    userId: string,
  ): Promise<ClientContext> {
    const membership = await this.prisma.membership.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { role: true, suspended: true, activeClientId: true },
    });
    if (!membership || membership.suspended) {
      throw new ForbiddenException(
        'You do not have active access to this organization',
      );
    }
    if (!membership.activeClientId) {
      return this.organizationContext(organizationId);
    }
    return this.requireClient(
      organizationId,
      { userId, orgRole: membership.role },
      membership.activeClientId,
      'view',
    );
  }

  async capture(organizationId: string, user: AuthUser): Promise<ClientContext> {
    return this.captureForUser(organizationId, user.id);
  }

  organizationContext(organizationId: string): ClientContext {
    return {
      organizationId,
      clientId: null,
      status: null,
      canContribute: true,
      canManage: false,
    };
  }

  assertWritable(context: ClientContext) {
    if (
      context.clientId &&
      context.status === ClientWorkspaceStatus.ARCHIVED
    ) {
      throw new ConflictException('This client is archived and read-only');
    }
    if (context.clientId && !context.canContribute) {
      throw new ForbiddenException('You have read-only access to this client');
    }
  }

  async requireClient(
    organizationId: string,
    actor: Actor,
    clientId: string,
    capability: ClientCapability,
  ): Promise<ClientContext> {
    const client = await this.prisma.withTenant(organizationId, (tx) =>
      tx.clientWorkspace.findFirst({
        where: { id: clientId, organizationId },
        select: { id: true, status: true, organizationId: true },
      }),
    );
    if (!client) throw new NotFoundException('Client not found');

    const access = await this.resolveRole(organizationId, actor, client.id);
    if (!access) throw new NotFoundException('Client not found');
    if (capability === 'contribute' && !access.canContribute) {
      throw new ForbiddenException('You have read-only access to this client');
    }
    if (capability === 'manage' && !access.canManage) {
      throw new ForbiddenException(
        'You cannot change this client',
      );
    }
    return {
      organizationId,
      clientId: client.id,
      status: client.status,
      canContribute: access.canContribute,
      canManage: access.canManage,
    };
  }

  async resolveRole(organizationId: string, actor: Actor, clientId: string) {
    if (actor.orgRole === MembershipRole.ADMIN) {
      return { canContribute: true, canManage: true, assignmentRole: null };
    }
    const [organization, assignment] = await Promise.all([
      this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: { clientAccessMode: true },
      }),
      this.prisma.withTenant(organizationId, (tx) =>
        tx.clientAssignment.findUnique({
          where: { clientId_userId: { clientId, userId: actor.userId } },
          select: { role: true },
        }),
      ),
    ]);
    const shared = organization?.clientAccessMode === ClientAccessMode.SHARED;
    const role = assignment?.role ?? (shared ? ClientAssignmentRole.CONTRIBUTOR : null);
    if (!role) return null;
    return {
      assignmentRole: assignment?.role ?? null,
      canContribute: role !== ClientAssignmentRole.VIEWER,
      canManage: role === ClientAssignmentRole.MANAGER,
    };
  }
}
