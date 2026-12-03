import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InviteStatus,
  MembershipRole,
  OrganizationDomainStatus,
  OrganizationJoinRequestStatus,
  Prisma,
} from '@contexual/database';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { lockUserRow } from '../database/lock-user';
import { MailService } from '../mail/mail.service';
import { getPlanLimits } from '../organizations/plan-limits';
import { RATE_LIMITS } from '../rate-limit/rate-limit.policies';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import { emailHost } from './domain-name';
import {
  lockDomainRow,
  lockJoinRequestRow,
  lockOrganization,
} from './domain-locks';
import { settle, type TxOutcome } from './tx-outcome';

export const JOIN_MESSAGES = {
  emailRequired: 'Email verification required',
  notAccepting: 'This organization is not accepting domain requests',
  alreadyMember: 'You already belong to this organization',
  alreadyPending: 'A request is already pending',
  notPending: 'This request is no longer pending',
  unavailable: 'Domain join is not currently available',
  notFound: 'Request not found',
  emailMismatch: "The requester's email no longer matches this domain.",
  seat: (maxMembers: number) =>
    `Your plan allows up to ${maxMembers} members. Upgrade your plan to invite more.`,
} as const;

type RequestView = {
  id: string;
  userId: string;
  name: string;
  email: string;
  matchedDomain: string;
  status: OrganizationJoinRequestStatus;
  createdAt: string;
  resolvedAt: string | null;
  resolutionCode: string | null;
  rejectionNote: string | null;
};

type ApproveValue = {
  ok: true;
  userId: string;
  activeOrgChanged: boolean;
  organizationName: string;
  email: string;
  name: string;
};

@Injectable()
export class DomainJoinRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly mail: MailService,
    private readonly rateLimits: RateLimitService,
    private readonly config: ConfigService,
  ) {}

  async eligibility(user: AuthUser) {
    if (!user.emailVerifiedAt) {
      return settle({
        ok: false,
        httpStatus: 403,
        message: JOIN_MESSAGES.emailRequired,
      });
    }
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { email: true, emailVerifiedAt: true },
    });
    if (!dbUser?.emailVerifiedAt) {
      return settle({
        ok: false,
        httpStatus: 403,
        message: JOIN_MESSAGES.emailRequired,
      });
    }
    const host = emailHost(dbUser.email);
    if (!host) return { emailDomain: '', matches: [] };

    const [domains, requests, memberships] = await Promise.all([
      this.prisma.organizationDomain.findMany({
        where: {
          domain: host,
          status: OrganizationDomainStatus.VERIFIED,
          joinEnabled: true,
        },
        include: { organization: { select: { id: true, name: true } } },
      }),
      this.prisma.organizationJoinRequest.findMany({
        where: { userId: user.id, matchedDomain: host },
        orderBy: { createdAt: 'desc' },
        include: { organization: { select: { id: true, name: true } } },
      }),
      this.prisma.membership.findMany({
        where: { userId: user.id },
        select: { organizationId: true, suspended: true },
      }),
    ]);
    const memberByOrg = new Map(
      memberships.map((row) => [row.organizationId, row]),
    );
    const accepting = new Set(domains.map((domain) => domain.organizationId));
    const orgIds = new Set<string>();
    for (const domain of domains) {
      if (!memberByOrg.has(domain.organizationId)) {
        orgIds.add(domain.organizationId);
      }
    }
    for (const request of requests) {
      orgIds.add(request.organizationId);
    }

    return {
      emailDomain: host,
      matches: [...orgIds].map((organizationId) => {
        const pending = requests.find(
          (request) =>
            request.organizationId === organizationId &&
            request.status === OrganizationJoinRequestStatus.PENDING,
        );
        const lastTerminal = requests.find(
          (request) =>
            request.organizationId === organizationId &&
            request.status !== OrganizationJoinRequestStatus.PENDING,
        );
        const member = memberByOrg.get(organizationId);
        const organizationName =
          pending?.organization.name ??
          domains.find((domain) => domain.organizationId === organizationId)
            ?.organization.name ??
          lastTerminal?.organization.name ??
          'Organization';
        return {
          organizationId,
          organizationName,
          pendingRequest: pending
            ? { id: pending.id, createdAt: pending.createdAt.toISOString() }
            : null,
          lastResolvedStatus: pending ? null : (lastTerminal?.status ?? null),
          joinAvailable: accepting.has(organizationId) && !member,
          membership: member ? { suspended: member.suspended } : null,
        };
      }),
    };
  }

  async create(
    user: AuthUser,
    organizationId: string,
  ): Promise<{ id: string; status: 'PENDING'; organizationName: string }> {
    await this.rateLimits.consume(RATE_LIMITS.domainJoinRequestUser, user.id);
    if (!user.emailVerifiedAt) {
      return settle({
        ok: false,
        httpStatus: 403,
        message: JOIN_MESSAGES.emailRequired,
      });
    }
    const dbUser = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { email: true, emailVerifiedAt: true, name: true },
    });
    if (!dbUser?.emailVerifiedAt) {
      return settle({
        ok: false,
        httpStatus: 403,
        message: JOIN_MESSAGES.emailRequired,
      });
    }
    const host = emailHost(dbUser.email);
    if (!host) {
      return settle({
        ok: false,
        httpStatus: 404,
        message: JOIN_MESSAGES.notAccepting,
      });
    }

    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        await lockUserRow(tx, user.id);
        await lockOrganization(tx, organizationId);
        const domain = await tx.organizationDomain.findFirst({
          where: {
            organizationId,
            domain: host,
            status: OrganizationDomainStatus.VERIFIED,
            joinEnabled: true,
          },
        });
        if (!domain) {
          return {
            ok: false as const,
            httpStatus: 404 as const,
            message: JOIN_MESSAGES.notAccepting,
          };
        }
        await lockDomainRow(tx, domain.id);
        const currentDomain = await tx.organizationDomain.findFirst({
          where: {
            id: domain.id,
            organizationId,
            domain: host,
            status: OrganizationDomainStatus.VERIFIED,
            joinEnabled: true,
          },
        });
        if (!currentDomain) {
          return {
            ok: false as const,
            httpStatus: 404 as const,
            message: JOIN_MESSAGES.notAccepting,
          };
        }
        const membership = await tx.membership.findUnique({
          where: {
            userId_organizationId: { userId: user.id, organizationId },
          },
        });
        if (membership) {
          return {
            ok: false as const,
            httpStatus: 409 as const,
            message: JOIN_MESSAGES.alreadyMember,
          };
        }
        const pending = await tx.organizationJoinRequest.findFirst({
          where: {
            organizationId,
            userId: user.id,
            status: OrganizationJoinRequestStatus.PENDING,
          },
        });
        if (pending) {
          return {
            ok: false as const,
            httpStatus: 409 as const,
            message: JOIN_MESSAGES.alreadyPending,
          };
        }
        const organization = await tx.organization.findUnique({
          where: { id: organizationId },
          select: { name: true },
        });
        const created = await tx.organizationJoinRequest.create({
          data: {
            organizationId,
            userId: user.id,
            domainId: currentDomain.id,
            matchedDomain: host,
            emailAtRequest: dbUser.email.toLowerCase(),
            status: OrganizationJoinRequestStatus.PENDING,
            pendingKey: `${organizationId}:${user.id}`,
          },
        });
        return {
          ok: true as const,
          value: {
            id: created.id,
            status: 'PENDING' as const,
            organizationName: organization?.name ?? 'your organization',
          },
          audit: {
            action: 'domain_request.created',
            details: {
              requestId: created.id,
              userId: user.id,
              domain: host,
            },
          },
        };
      });
      const created = await this.finish(organizationId, user.id, outcome);
      await this.notifyAdmins(
        organizationId,
        created.id,
        created.organizationName,
        dbUser.name,
        dbUser.email.toLowerCase(),
      );
      return created;
    } catch (error) {
      if (isUniqueViolation(error, 'pendingKey')) {
        return settle({
          ok: false,
          httpStatus: 409,
          message: JOIN_MESSAGES.alreadyPending,
        });
      }
      if (isRecordMissing(error)) {
        return settle({
          ok: false,
          httpStatus: 404,
          message: JOIN_MESSAGES.notAccepting,
        });
      }
      throw error;
    }
  }

  async cancel(user: AuthUser, requestId: string) {
    const existing = await this.prisma.organizationJoinRequest.findFirst({
      where: { id: requestId, userId: user.id },
    });
    if (!existing) {
      return settle({
        ok: false,
        httpStatus: 404,
        message: JOIN_MESSAGES.notFound,
      });
    }
    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockUserRow(tx, user.id);
      await lockOrganization(tx, existing.organizationId);
      const locked = await lockJoinRequestRow(tx, requestId);
      const current = locked
        ? await tx.organizationJoinRequest.findUnique({
            where: { id: requestId },
          })
        : null;
      if (!current || current.userId !== user.id) {
        return {
          ok: false as const,
          httpStatus: 404 as const,
          message: JOIN_MESSAGES.notFound,
        };
      }
      if (current.status !== OrganizationJoinRequestStatus.PENDING) {
        return {
          ok: false as const,
          httpStatus: 409 as const,
          message: JOIN_MESSAGES.notPending,
        };
      }
      await tx.organizationJoinRequest.update({
        where: { id: requestId },
        data: {
          status: OrganizationJoinRequestStatus.CANCELLED,
          resolutionCode: 'user_cancelled',
          pendingKey: null,
          resolvedAt: new Date(),
          resolvedById: user.id,
        },
      });
      return {
        ok: true as const,
        value: { ok: true as const },
        audit: {
          action: 'domain_request.cancelled',
          details: {
            requestId,
            userId: user.id,
            resolutionCode: 'user_cancelled',
          },
        },
      };
    });
    await this.finish(existing.organizationId, user.id, outcome);
    return { ok: true as const };
  }

  async list(organizationId: string, status?: OrganizationJoinRequestStatus) {
    const requests = await this.prisma.organizationJoinRequest.findMany({
      where: {
        organizationId,
        status: status ?? OrganizationJoinRequestStatus.PENDING,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { user: { select: { id: true, name: true, email: true } } },
    });
    return {
      requests: requests.map(
        (request): RequestView => ({
          id: request.id,
          userId: request.user.id,
          name: request.user.name,
          email: request.user.email,
          matchedDomain: request.matchedDomain,
          status: request.status,
          createdAt: request.createdAt.toISOString(),
          resolvedAt: request.resolvedAt?.toISOString() ?? null,
          resolutionCode: request.resolutionCode,
          rejectionNote: request.rejectionNote,
        }),
      ),
    };
  }

  async approve(organizationId: string, actorId: string, requestId: string) {
    await this.rateLimits.consume(RATE_LIMITS.domainJoinReviewUser, actorId);
    const existing = await this.ownedRequest(organizationId, requestId);
    const outcome = await this.prisma.$transaction(
      async (tx): Promise<TxOutcome<ApproveValue>> => {
        await lockUserRow(tx, existing.userId);
        await lockOrganization(tx, organizationId);
        await lockDomainRowIfPresent(tx, existing.domainId);
        const locked = await lockJoinRequestRow(tx, requestId);
        const current = locked
          ? await tx.organizationJoinRequest.findUnique({
              where: { id: requestId },
            })
          : null;
        if (!current || current.organizationId !== organizationId) {
          return refused(404, JOIN_MESSAGES.notFound);
        }
        if (current.status !== OrganizationJoinRequestStatus.PENDING) {
          return refused(409, JOIN_MESSAGES.notPending);
        }
        const requester = await tx.user.findUnique({
          where: { id: current.userId },
          select: {
            id: true,
            email: true,
            name: true,
            emailVerifiedAt: true,
            activeOrganizationId: true,
          },
        });
        const host = requester ? emailHost(requester.email) : null;
        if (
          !requester?.emailVerifiedAt ||
          requester.email.toLowerCase() !== current.emailAtRequest ||
          host !== current.matchedDomain
        ) {
          await cancelRequest(tx, requestId, 'email_mismatch', actorId);
          return {
            ...refused(409, JOIN_MESSAGES.emailMismatch),
            audit: cancelAudit(requestId, current.userId, 'email_mismatch'),
          };
        }
        const domain = current.domainId
          ? await tx.organizationDomain.findFirst({
              where: { id: current.domainId, organizationId },
            })
          : null;
        if (!domain) {
          await cancelRequest(tx, requestId, 'domain_removed', actorId);
          return {
            ...refused(409, JOIN_MESSAGES.unavailable),
            audit: cancelAudit(requestId, current.userId, 'domain_removed'),
          };
        }
        if (
          domain.status !== OrganizationDomainStatus.VERIFIED ||
          !domain.joinEnabled
        ) {
          return refused(409, JOIN_MESSAGES.unavailable);
        }
        const membership = await tx.membership.findUnique({
          where: {
            userId_organizationId: {
              userId: current.userId,
              organizationId,
            },
          },
        });
        if (membership) {
          await cancelRequest(tx, requestId, 'already_member', actorId);
          return {
            ...refused(409, JOIN_MESSAGES.alreadyMember),
            audit: cancelAudit(requestId, current.userId, 'already_member'),
          };
        }
        const organization = await tx.organization.findUnique({
          where: { id: organizationId },
          select: { planTier: true, name: true },
        });
        if (!organization) return refused(404, JOIN_MESSAGES.notFound);
        const maxMembers = getPlanLimits(organization.planTier).maxMembers;
        const [memberCount, pendingInvites] = await Promise.all([
          tx.membership.count({ where: { organizationId } }),
          tx.invite.count({
            where: { organizationId, status: InviteStatus.PENDING },
          }),
        ]);
        if (memberCount + pendingInvites >= maxMembers) {
          return refused(403, JOIN_MESSAGES.seat(maxMembers));
        }
        const inserted = await tx.membership.createMany({
          data: [
            {
              userId: current.userId,
              organizationId,
              role: MembershipRole.MEMBER,
            },
          ],
          skipDuplicates: true,
        });
        if (inserted.count === 0) {
          await cancelRequest(tx, requestId, 'already_member', actorId);
          return {
            ...refused(409, JOIN_MESSAGES.alreadyMember),
            audit: cancelAudit(requestId, current.userId, 'already_member'),
          };
        }
        await tx.organizationJoinRequest.update({
          where: { id: requestId },
          data: {
            status: OrganizationJoinRequestStatus.APPROVED,
            pendingKey: null,
            resolvedAt: new Date(),
            resolvedById: actorId,
          },
        });
        const active = await tx.user.updateMany({
          where: { id: current.userId, activeOrganizationId: null },
          data: { activeOrganizationId: organizationId },
        });
        const value: ApproveValue = {
          ok: true,
          userId: current.userId,
          activeOrgChanged: active.count === 1,
          organizationName: organization.name,
          email: requester.email,
          name: requester.name,
        };
        return {
          ok: true as const,
          value,
          audit: {
            action: 'domain_request.approved',
            details: {
              requestId,
              userId: current.userId,
              role: 'MEMBER',
            },
          },
        };
      },
    );
    const approved = await this.finish(organizationId, actorId, outcome);
    const dashboardUrl = `${this.webUrl()}/dashboard`;
    await this.mail.sendDomainJoinApproved({
      to: approved.email,
      name: approved.name,
      organizationName: approved.organizationName,
      dashboardUrl,
      activeOrgChanged: approved.activeOrgChanged,
      idempotencyKey: `domain-join-approved:${requestId}`,
    });
    return { ok: true as const, userId: approved.userId };
  }

  async reject(
    organizationId: string,
    actorId: string,
    requestId: string,
    note?: string,
  ) {
    await this.rateLimits.consume(RATE_LIMITS.domainJoinReviewUser, actorId);
    const existing = await this.ownedRequest(organizationId, requestId);
    const rejectionNote = note?.trim() ? note.trim() : null;
    const outcome = await this.prisma.$transaction(
      async (
        tx,
      ): Promise<
        TxOutcome<{ email: string; name: string; organizationName: string }>
      > => {
        await lockUserRow(tx, existing.userId);
        await lockOrganization(tx, organizationId);
        const locked = await lockJoinRequestRow(tx, requestId);
        const current = locked
          ? await tx.organizationJoinRequest.findUnique({
              where: { id: requestId },
              include: {
                user: { select: { email: true, name: true } },
                organization: { select: { name: true } },
              },
            })
          : null;
        if (!current || current.organizationId !== organizationId) {
          return refused(404, JOIN_MESSAGES.notFound);
        }
        if (current.status !== OrganizationJoinRequestStatus.PENDING) {
          return refused(409, JOIN_MESSAGES.notPending);
        }
        await tx.organizationJoinRequest.update({
          where: { id: requestId },
          data: {
            status: OrganizationJoinRequestStatus.REJECTED,
            resolutionCode: 'rejected',
            rejectionNote,
            pendingKey: null,
            resolvedAt: new Date(),
            resolvedById: actorId,
          },
        });
        return {
          ok: true as const,
          value: {
            email: current.user.email,
            name: current.user.name,
            organizationName: current.organization.name,
          },
          audit: {
            action: 'domain_request.rejected',
            details: { requestId, userId: current.userId },
          },
        };
      },
    );
    const rejected = await this.finish(organizationId, actorId, outcome);
    await this.mail.sendDomainJoinRejected({
      to: rejected.email,
      name: rejected.name,
      organizationName: rejected.organizationName,
      note: rejectionNote,
      idempotencyKey: `domain-join-rejected:${requestId}`,
    });
    return { ok: true as const };
  }

  private async ownedRequest(organizationId: string, requestId: string) {
    const request = await this.prisma.organizationJoinRequest.findFirst({
      where: { id: requestId, organizationId },
    });
    if (!request) throw new NotFoundException(JOIN_MESSAGES.notFound);
    return request;
  }

  private async finish<T>(
    organizationId: string,
    actorId: string,
    outcome: TxOutcome<T>,
  ): Promise<T> {
    if (outcome.audit) {
      await this.audit.record({
        organizationId,
        actorId,
        action: outcome.audit.action,
        details: outcome.audit.details,
      });
    }
    return settle(outcome);
  }

  private async notifyAdmins(
    organizationId: string,
    requestId: string,
    organizationName: string,
    requesterName: string,
    requesterEmail: string,
  ) {
    const admins = await this.prisma.membership.findMany({
      where: {
        organizationId,
        role: MembershipRole.ADMIN,
        suspended: false,
      },
      include: { user: { select: { id: true, email: true } } },
    });
    const reviewUrl = `${this.webUrl()}/dashboard/team`;
    for (const admin of admins) {
      await this.mail.sendDomainJoinRequested({
        to: admin.user.email,
        organizationName,
        requesterName,
        requesterEmail,
        reviewUrl,
        idempotencyKey: `domain-join-request:${requestId}:${admin.user.id}`,
      });
    }
  }

  private webUrl(): string {
    return this.config.get<string>('WEB_URL') ?? 'http://localhost:3000';
  }
}

function refused<T>(
  httpStatus: 400 | 403 | 404 | 409,
  message: string,
): TxOutcome<T> {
  return { ok: false, httpStatus, message };
}

function cancelAudit(
  requestId: string,
  userId: string,
  resolutionCode: string,
) {
  return {
    action: 'domain_request.cancelled',
    details: { requestId, userId, resolutionCode },
  };
}

async function cancelRequest(
  tx: Prisma.TransactionClient,
  requestId: string,
  resolutionCode: string,
  actorId: string,
) {
  await tx.organizationJoinRequest.update({
    where: { id: requestId },
    data: {
      status: OrganizationJoinRequestStatus.CANCELLED,
      resolutionCode,
      pendingKey: null,
      resolvedAt: new Date(),
      resolvedById: actorId,
    },
  });
}

async function lockDomainRowIfPresent(
  tx: Prisma.TransactionClient,
  domainId: string | null,
) {
  if (domainId) await lockDomainRow(tx, domainId);
}

function isUniqueViolation(error: unknown, field: string): boolean {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    error.code !== 'P2002'
  ) {
    return false;
  }
  const target = (error.meta as { target?: unknown } | undefined)?.target;
  if (Array.isArray(target)) {
    return target.some((item) => String(item).includes(field));
  }
  if (typeof target === 'string') return target.includes(field);
  return true;
}

function isRecordMissing(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2025'
  );
}
