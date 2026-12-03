import { randomBytes } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import {
  OrganizationDomainStatus,
  OrganizationJoinRequestStatus,
  Prisma,
  type OrganizationDomain,
} from '@contexual/database';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { RATE_LIMITS } from '../rate-limit/rate-limit.policies';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import { NodeDomainDnsLookup } from './domain-dns.lookup';
import { normalizeOrganizationDomain, txtRecordMatches } from './domain-name';
import {
  lockDomainRow,
  lockOrganization,
  lockUsersInOrder,
} from './domain-locks';
import { settle, type TxOutcome } from './tx-outcome';

const CHALLENGE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CLAIM_ATTEMPTS = 3;

export const DOMAIN_MESSAGES = {
  claimed: 'This domain is already claimed.',
  notFound: 'Domain not found',
  expired:
    'This verification challenge has expired. Generate a new record and try again.',
  changed: 'This domain changed. Refresh and try again.',
  challengeChanged: 'This domain challenge changed. Refresh and try again.',
  dnsFailed: 'DNS verification failed. Publish the TXT record and try again.',
  enableFirst: 'Verify this domain before enabling requests.',
  recheckFirst: 'Verify this domain before rechecking.',
} as const;

export type DomainView = {
  id: string;
  domain: string;
  status: OrganizationDomainStatus;
  joinEnabled: boolean;
  challengeHost: string;
  challengeRecord: string;
  challengeExpiresAt: string;
  verifiedAt: string | null;
  lastCheckedAt: string | null;
  createdAt: string;
};

type DomainAttempt<T> = TxOutcome<T> | { retry: true };

@Injectable()
export class OrganizationDomainsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dns: NodeDomainDnsLookup,
    private readonly audit: AuditService,
    private readonly rateLimits: RateLimitService,
  ) {}

  async list(organizationId: string): Promise<{ domains: DomainView[] }> {
    const domains = await this.prisma.organizationDomain.findMany({
      where: { organizationId },
      orderBy: { createdAt: 'asc' },
    });
    return { domains: domains.map(toDomainView) };
  }

  async add(
    organizationId: string,
    actorId: string,
    rawDomain: string,
  ): Promise<DomainView> {
    await this.rateLimits.consume(RATE_LIMITS.domainAddOrg, organizationId);
    const normalized = normalizeOrganizationDomain(rawDomain);
    if (!normalized.ok) {
      return settle({
        ok: false,
        httpStatus: 400,
        message: normalized.message,
      });
    }

    const token = randomBytes(32).toString('base64url');
    const challengeExpiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.organizationDomain.findUnique({
          where: { domain: normalized.domain },
        });
        if (existing) {
          const expired =
            existing.status === OrganizationDomainStatus.PENDING &&
            existing.challengeExpiresAt < new Date();
          if (!expired) {
            return {
              ok: false as const,
              httpStatus: 409 as const,
              message: DOMAIN_MESSAGES.claimed,
            };
          }
          await tx.organizationDomain.delete({ where: { id: existing.id } });
        }
        const created = await tx.organizationDomain.create({
          data: {
            organizationId,
            domain: normalized.domain,
            status: OrganizationDomainStatus.PENDING,
            challengeToken: token,
            challengeExpiresAt,
            joinEnabled: false,
            version: 0,
            createdById: actorId,
          },
        });
        return {
          ok: true as const,
          value: created,
          audit: {
            action: 'domain.added',
            details: { domainId: created.id, domain: created.domain },
          },
        };
      });
      return toDomainView(await this.finish(organizationId, actorId, outcome));
    } catch (error) {
      if (isUniqueViolation(error, 'domain')) {
        return settle({
          ok: false,
          httpStatus: 409,
          message: DOMAIN_MESSAGES.claimed,
        });
      }
      throw error;
    }
  }

  async verify(
    organizationId: string,
    actorId: string,
    domainId: string,
    ip: string,
  ): Promise<DomainView> {
    await this.rateLimits.consume(RATE_LIMITS.domainVerifyOrg, organizationId);
    await this.rateLimits.consume(RATE_LIMITS.domainVerifyIp, ip);
    const snapshot = await this.findOwned(organizationId, domainId);
    if (snapshot.status === OrganizationDomainStatus.VERIFIED) {
      return toDomainView(snapshot);
    }
    if (snapshot.challengeExpiresAt < new Date()) {
      return settle({
        ok: false,
        httpStatus: 409,
        message: DOMAIN_MESSAGES.expired,
      });
    }

    const records = await this.dns.resolveTxt(challengeHost(snapshot.domain));
    const matched = txtRecordMatches(
      records,
      challengeRecord(snapshot.challengeToken),
    );
    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      await lockDomainRow(tx, domainId);
      const current = await tx.organizationDomain.findUnique({
        where: { id: domainId },
      });
      const sameChallenge = matchesSnapshot(current, snapshot, organizationId);
      if (!sameChallenge) {
        return classifyDnsMiss(current, snapshot, organizationId, 'verify');
      }
      if (current.challengeExpiresAt < new Date()) {
        return {
          ok: false as const,
          httpStatus: 409 as const,
          message: DOMAIN_MESSAGES.expired,
        };
      }
      if (!matched) {
        const wrote = await tx.organizationDomain.updateMany({
          where: snapshotWhere(snapshot),
          data: { lastCheckedAt: new Date() },
        });
        if (wrote.count !== 1) {
          const again = await tx.organizationDomain.findUnique({
            where: { id: domainId },
          });
          return classifyDnsMiss(again, snapshot, organizationId, 'verify');
        }
        return {
          ok: false as const,
          httpStatus: 400 as const,
          message: DOMAIN_MESSAGES.dnsFailed,
          audit: {
            action: 'domain.verification_failed',
            details: { domainId: snapshot.id, domain: snapshot.domain },
          },
        };
      }
      const wrote = await tx.organizationDomain.updateMany({
        where: {
          ...snapshotWhere(snapshot),
          challengeExpiresAt: { gt: new Date() },
        },
        data: {
          status: OrganizationDomainStatus.VERIFIED,
          verifiedAt: new Date(),
          lastCheckedAt: new Date(),
          version: { increment: 1 },
        },
      });
      if (wrote.count !== 1) {
        const again = await tx.organizationDomain.findUnique({
          where: { id: domainId },
        });
        return classifyDnsMiss(again, snapshot, organizationId, 'verify');
      }
      const fresh = await tx.organizationDomain.findUniqueOrThrow({
        where: { id: domainId },
      });
      return {
        ok: true as const,
        value: fresh,
        audit: {
          action: 'domain.verified',
          details: { domainId: fresh.id, domain: fresh.domain },
        },
      };
    });
    return toDomainView(await this.finish(organizationId, actorId, outcome));
  }

  async recheck(
    organizationId: string,
    actorId: string,
    domainId: string,
  ): Promise<DomainView> {
    await this.rateLimits.consume(RATE_LIMITS.domainRecheckOrg, organizationId);
    const snapshot = await this.findOwned(organizationId, domainId);
    if (snapshot.status !== OrganizationDomainStatus.VERIFIED) {
      return settle({
        ok: false,
        httpStatus: 409,
        message: DOMAIN_MESSAGES.recheckFirst,
      });
    }
    const records = await this.dns.resolveTxt(challengeHost(snapshot.domain));
    const matched = txtRecordMatches(
      records,
      challengeRecord(snapshot.challengeToken),
    );
    if (matched) {
      const outcome = await this.prisma.$transaction(async (tx) => {
        await lockOrganization(tx, organizationId);
        await lockDomainRow(tx, domainId);
        const wrote = await tx.organizationDomain.updateMany({
          where: {
            ...snapshotWhere(snapshot),
            status: OrganizationDomainStatus.VERIFIED,
          },
          data: {
            lastCheckedAt: new Date(),
            version: { increment: 1 },
          },
        });
        if (wrote.count !== 1) {
          const again = await tx.organizationDomain.findUnique({
            where: { id: domainId },
          });
          return classifyDnsMiss(again, snapshot, organizationId, 'recheck');
        }
        const fresh = await tx.organizationDomain.findUniqueOrThrow({
          where: { id: domainId },
        });
        return {
          ok: true as const,
          value: fresh,
          audit: {
            action: 'domain.rechecked',
            details: { domainId: fresh.id, domain: fresh.domain },
          },
        };
      });
      return toDomainView(await this.finish(organizationId, actorId, outcome));
    }

    const outcome = await this.withPendingUsers(
      domainId,
      organizationId,
      async (tx, userIds) => {
        await lockDomainRow(tx, domainId);
        const token = randomBytes(32).toString('base64url');
        const wrote = await tx.organizationDomain.updateMany({
          where: {
            ...snapshotWhere(snapshot),
            status: OrganizationDomainStatus.VERIFIED,
          },
          data: {
            status: OrganizationDomainStatus.PENDING,
            joinEnabled: false,
            verifiedAt: null,
            lastCheckedAt: new Date(),
            challengeToken: token,
            challengeExpiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
            version: { increment: 1 },
          },
        });
        if (wrote.count !== 1) {
          const again = await tx.organizationDomain.findUnique({
            where: { id: domainId },
          });
          return classifyDnsMiss(again, snapshot, organizationId, 'recheck');
        }
        await cancelPendingRequests(
          tx,
          organizationId,
          domainId,
          userIds,
          'domain_recheck_failed',
          actorId,
        );
        const fresh = await tx.organizationDomain.findUniqueOrThrow({
          where: { id: domainId },
        });
        return {
          ok: true as const,
          value: fresh,
          audit: {
            action: 'domain.recheck_failed',
            details: { domainId: fresh.id, domain: fresh.domain },
          },
        };
      },
    );
    return toDomainView(await this.finish(organizationId, actorId, outcome));
  }

  async regenerate(
    organizationId: string,
    actorId: string,
    domainId: string,
  ): Promise<DomainView> {
    await this.findOwned(organizationId, domainId);
    const outcome = await this.withPendingUsers(
      domainId,
      organizationId,
      async (tx, userIds) => {
        const locked = await lockDomainRow(tx, domainId);
        const current = locked
          ? await tx.organizationDomain.findUnique({ where: { id: domainId } })
          : null;
        if (!current || current.organizationId !== organizationId) {
          return {
            ok: false as const,
            httpStatus: 404 as const,
            message: DOMAIN_MESSAGES.notFound,
          };
        }
        const token = randomBytes(32).toString('base64url');
        await tx.organizationDomain.update({
          where: { id: domainId },
          data: {
            status: OrganizationDomainStatus.PENDING,
            joinEnabled: false,
            verifiedAt: null,
            challengeToken: token,
            challengeExpiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
            version: { increment: 1 },
          },
        });
        await cancelPendingRequests(
          tx,
          organizationId,
          domainId,
          userIds,
          'domain_reissued',
          actorId,
        );
        const fresh = await tx.organizationDomain.findUniqueOrThrow({
          where: { id: domainId },
        });
        return {
          ok: true as const,
          value: fresh,
          audit: {
            action: 'domain.challenge_reissued',
            details: { domainId: fresh.id, domain: fresh.domain },
          },
        };
      },
    );
    return toDomainView(await this.finish(organizationId, actorId, outcome));
  }

  async setJoinEnabled(
    organizationId: string,
    actorId: string,
    domainId: string,
    joinEnabled: boolean,
  ): Promise<DomainView> {
    const outcome = await this.prisma.$transaction(async (tx) => {
      await lockOrganization(tx, organizationId);
      await lockDomainRow(tx, domainId);
      const current = await tx.organizationDomain.findUnique({
        where: { id: domainId },
      });
      if (!current || current.organizationId !== organizationId) {
        return {
          ok: false as const,
          httpStatus: 404 as const,
          message: DOMAIN_MESSAGES.notFound,
        };
      }
      if (joinEnabled) {
        const wrote = await tx.organizationDomain.updateMany({
          where: {
            id: domainId,
            organizationId,
            status: OrganizationDomainStatus.VERIFIED,
          },
          data: { joinEnabled: true, version: { increment: 1 } },
        });
        if (wrote.count !== 1) {
          const again = await tx.organizationDomain.findUnique({
            where: { id: domainId },
          });
          if (!again || again.organizationId !== organizationId) {
            return {
              ok: false as const,
              httpStatus: 404 as const,
              message: DOMAIN_MESSAGES.notFound,
            };
          }
          return {
            ok: false as const,
            httpStatus: 409 as const,
            message: DOMAIN_MESSAGES.enableFirst,
          };
        }
      } else {
        const wrote = await tx.organizationDomain.updateMany({
          where: { id: domainId, organizationId },
          data: { joinEnabled: false, version: { increment: 1 } },
        });
        if (wrote.count !== 1) {
          return {
            ok: false as const,
            httpStatus: 404 as const,
            message: DOMAIN_MESSAGES.notFound,
          };
        }
      }
      const fresh = await tx.organizationDomain.findUniqueOrThrow({
        where: { id: domainId },
      });
      return {
        ok: true as const,
        value: fresh,
        audit: {
          action: joinEnabled ? 'domain.join_enabled' : 'domain.join_disabled',
          details: { domainId: fresh.id, domain: fresh.domain },
        },
      };
    });
    return toDomainView(await this.finish(organizationId, actorId, outcome));
  }

  async remove(organizationId: string, actorId: string, domainId: string) {
    const existing = await this.findOwned(organizationId, domainId);
    const outcome = await this.withPendingUsers(
      domainId,
      organizationId,
      async (tx, userIds) => {
        const locked = await lockDomainRow(tx, domainId);
        const current = locked
          ? await tx.organizationDomain.findUnique({ where: { id: domainId } })
          : null;
        if (!current || current.organizationId !== organizationId) {
          return {
            ok: false as const,
            httpStatus: 404 as const,
            message: DOMAIN_MESSAGES.notFound,
          };
        }
        await cancelPendingRequests(
          tx,
          organizationId,
          domainId,
          userIds,
          'domain_removed',
          actorId,
        );
        await tx.organizationDomain.delete({ where: { id: domainId } });
        return {
          ok: true as const,
          value: { ok: true as const },
          audit: {
            action: 'domain.removed',
            details: { domainId, domain: existing.domain },
          },
        };
      },
    );
    await this.finish(organizationId, actorId, outcome);
    return { ok: true as const };
  }

  private async findOwned(
    organizationId: string,
    domainId: string,
  ): Promise<OrganizationDomain> {
    const domain = await this.prisma.organizationDomain.findFirst({
      where: { id: domainId, organizationId },
    });
    if (!domain) throw new NotFoundException(DOMAIN_MESSAGES.notFound);
    return domain;
  }

  private async withPendingUsers<T>(
    domainId: string,
    organizationId: string,
    run: (
      tx: Prisma.TransactionClient,
      userIds: string[],
    ) => Promise<TxOutcome<T>>,
  ): Promise<TxOutcome<T>> {
    for (let attempt = 0; attempt < CLAIM_ATTEMPTS; attempt += 1) {
      const pending = await this.prisma.organizationJoinRequest.findMany({
        where: {
          domainId,
          organizationId,
          status: OrganizationJoinRequestStatus.PENDING,
        },
        select: { userId: true },
      });
      const userIds = [...new Set(pending.map((row) => row.userId))].sort();
      const outcome: DomainAttempt<T> = await this.prisma.$transaction(
        async (tx) => {
          await lockUsersInOrder(tx, userIds);
          await lockOrganization(tx, organizationId);
          const current = await tx.organizationJoinRequest.findMany({
            where: {
              domainId,
              organizationId,
              status: OrganizationJoinRequestStatus.PENDING,
            },
            select: { userId: true },
          });
          const locked = new Set(userIds);
          const currentIds = [...new Set(current.map((row) => row.userId))];
          if (currentIds.some((id) => !locked.has(id))) {
            return { retry: true };
          }
          return run(tx, userIds);
        },
      );
      if ('retry' in outcome) continue;
      return outcome;
    }
    return {
      ok: false,
      httpStatus: 409,
      message: DOMAIN_MESSAGES.changed,
    };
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
}

export function challengeHost(domain: string): string {
  return `_promplex-verify.${domain}`;
}

export function challengeRecord(token: string): string {
  return `promplex-verify=${token}`;
}

export function toDomainView(row: OrganizationDomain): DomainView {
  return {
    id: row.id,
    domain: row.domain,
    status: row.status,
    joinEnabled: row.joinEnabled,
    challengeHost: challengeHost(row.domain),
    challengeRecord: challengeRecord(row.challengeToken),
    challengeExpiresAt: row.challengeExpiresAt.toISOString(),
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function snapshotWhere(snapshot: OrganizationDomain) {
  return {
    id: snapshot.id,
    organizationId: snapshot.organizationId,
    challengeToken: snapshot.challengeToken,
    status: snapshot.status,
    version: snapshot.version,
  };
}

function matchesSnapshot(
  current: OrganizationDomain | null,
  snapshot: OrganizationDomain,
  organizationId: string,
): current is OrganizationDomain {
  return (
    current !== null &&
    current.organizationId === organizationId &&
    current.challengeToken === snapshot.challengeToken &&
    current.status === snapshot.status &&
    current.version === snapshot.version
  );
}

function classifyDnsMiss(
  current: OrganizationDomain | null,
  snapshot: OrganizationDomain,
  organizationId: string,
  mode: 'verify' | 'recheck',
): TxOutcome<OrganizationDomain> {
  if (!current || current.organizationId !== organizationId) {
    return { ok: false, httpStatus: 404, message: DOMAIN_MESSAGES.notFound };
  }
  if (
    mode === 'verify' &&
    current.status === OrganizationDomainStatus.VERIFIED &&
    current.challengeToken === snapshot.challengeToken
  ) {
    return { ok: true, value: current };
  }
  if (
    mode === 'verify' &&
    current.challengeToken === snapshot.challengeToken &&
    current.status === OrganizationDomainStatus.PENDING &&
    current.version === snapshot.version &&
    current.challengeExpiresAt < new Date()
  ) {
    return { ok: false, httpStatus: 409, message: DOMAIN_MESSAGES.expired };
  }
  return {
    ok: false,
    httpStatus: 409,
    message: DOMAIN_MESSAGES.challengeChanged,
  };
}

async function cancelPendingRequests(
  tx: Prisma.TransactionClient,
  organizationId: string,
  domainId: string,
  userIds: string[],
  resolutionCode: string,
  actorId: string,
) {
  if (userIds.length === 0) return;
  await tx.organizationJoinRequest.updateMany({
    where: {
      organizationId,
      domainId,
      status: OrganizationJoinRequestStatus.PENDING,
      userId: { in: userIds },
    },
    data: {
      status: OrganizationJoinRequestStatus.CANCELLED,
      resolutionCode,
      pendingKey: null,
      resolvedAt: new Date(),
      resolvedById: actorId,
    },
  });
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
