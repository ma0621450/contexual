import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { MembershipRole, SessionAssurance } from '@contexual/database';
import type { AuthUser } from '../auth/auth.types';
import { OrganizationMfaPolicyService } from './organization-mfa-policy.service';

type AuditDetails = {
  previous: boolean;
  next: boolean;
  idempotencyKey: string;
  requestId?: string;
};

describe('OrganizationMfaPolicyService', () => {
  const state = {
    enforceMfa: false,
    role: MembershipRole.ADMIN as string,
    suspended: false,
    totpConfirmedAt: new Date() as Date | null,
    assurance: SessionAssurance.MFA_VERIFIED,
    revoked: false,
    deletion: false,
    audits: [] as AuditDetails[],
  };

  let queue = Promise.resolve();
  function answerLocks(strings: TemplateStringsArray) {
    const sql = strings.join(' ');
    if (sql.includes('"User"')) return Promise.resolve([]);
    if (sql.includes('"Membership"')) {
      return Promise.resolve([
        { role: state.role, suspended: state.suspended },
      ]);
    }
    if (sql.includes('"Organization"')) {
      return Promise.resolve([{ enforceMfa: state.enforceMfa }]);
    }
    return Promise.resolve([]);
  }
  const tx = {
    $queryRaw: jest.fn(answerLocks),
    organization: {
      updateMany: jest.fn(
        ({
          where,
          data,
        }: {
          where: { enforceMfa: boolean };
          data: { enforceMfa: boolean };
        }) => {
          if (where.enforceMfa !== state.enforceMfa) return { count: 0 };
          state.enforceMfa = data.enforceMfa;
          return { count: 1 };
        },
      ),
    },
    organizationDeletionRequest: {
      findFirst: jest.fn(() =>
        Promise.resolve(state.deletion ? { id: 'deletion-1' } : null),
      ),
    },
    refreshToken: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          userId: 'admin-1',
          assurance: state.assurance,
          revokedAt: state.revoked ? new Date() : null,
          expiresAt: new Date('2030-01-01T00:00:00.000Z'),
        }),
      ),
    },
    userMfa: {
      findUnique: jest.fn(() =>
        Promise.resolve(
          state.totpConfirmedAt
            ? { totpConfirmedAt: state.totpConfirmedAt }
            : null,
        ),
      ),
    },
    membership: {
      count: jest.fn(() =>
        Promise.resolve(
          state.role === MembershipRole.ADMIN &&
            !state.suspended &&
            state.totpConfirmedAt
            ? 1
            : 0,
        ),
      ),
      findUnique: jest.fn(() =>
        Promise.resolve({
          role: state.role,
          suspended: state.suspended,
        }),
      ),
      findMany: jest.fn(() =>
        Promise.resolve([
          { userId: 'admin-1', role: MembershipRole.ADMIN },
          { userId: 'member-1', role: MembershipRole.MEMBER },
        ]),
      ),
    },
    auditOutbox: {
      create: jest.fn(({ data }: { data: { details: AuditDetails } }) => {
        state.audits.push(data.details);
        return { id: `outbox-${state.audits.length}` };
      }),
    },
  };

  const prisma = {
    userMfa: {
      findMany: jest.fn(() =>
        Promise.resolve(state.totpConfirmedAt ? [{ userId: 'admin-1' }] : []),
      ),
    },
    organization: {
      findUnique: jest.fn(() =>
        Promise.resolve({ id: 'org-1', enforceMfa: state.enforceMfa }),
      ),
    },
    membership: tx.membership,
    organizationDeletionRequest: tx.organizationDeletionRequest,
    $transaction: jest.fn(
      (callback: (client: typeof tx) => Promise<unknown>) => {
        const run = queue.then(() => callback(tx));
        queue = run.then(
          () => undefined,
          () => undefined,
        );
        return run;
      },
    ),
  };
  const auditOutbox = { deliverByIds: jest.fn(() => Promise.resolve(1)) };
  const service = new OrganizationMfaPolicyService(
    prisma as never,
    auditOutbox as never,
  );

  const admin = {
    id: 'admin-1',
    email: 'admin@example.com',
    name: 'Admin',
    emailVerifiedAt: new Date(),
    sessionVersion: 1,
    activeOrganizationId: 'org-1',
    sessionId: 'session-1',
    memberships: [
      {
        id: 'membership-1',
        organizationId: 'org-1',
        role: MembershipRole.ADMIN,
        suspended: false,
      },
    ],
  } as AuthUser;

  function resetState() {
    state.enforceMfa = false;
    state.role = MembershipRole.ADMIN;
    state.suspended = false;
    state.totpConfirmedAt = new Date();
    state.assurance = SessionAssurance.MFA_VERIFIED;
    state.revoked = false;
    state.deletion = false;
    state.audits = [];
    queue = Promise.resolve();
  }

  beforeEach(() => {
    resetState();
    jest.clearAllMocks();
    tx.$queryRaw.mockImplementation(answerLocks);
  });

  it('reports enrollment counts and whether enforcement can be enabled', async () => {
    await expect(service.read(admin, 'org-1')).resolves.toEqual({
      enforceMfa: false,
      activeMemberCount: 2,
      confirmedMemberCount: 1,
      unenrolledMemberCount: 1,
      canEnable: true,
      reason: null,
      reasonCode: null,
    });
  });

  it('explains when no active administrator has a confirmed authenticator', async () => {
    state.totpConfirmedAt = null;

    await expect(service.read(admin, 'org-1')).resolves.toMatchObject({
      canEnable: false,
      reasonCode: 'no_eligible_admin',
    });
  });

  it('lets an eligible administrator enable enforcement once', async () => {
    const first = await service.enable(admin, 'org-1', 'req-1');
    const second = await service.enable(admin, 'org-1', 'req-1');

    expect(first).toEqual({ ok: true, enforceMfa: true, changed: true });
    expect(second.changed).toBe(false);
    expect(state.enforceMfa).toBe(true);
    expect(state.audits).toHaveLength(1);
    expect(state.audits[0]).toMatchObject({
      previous: false,
      next: true,
      requestId: 'req-1',
    });
    expect(auditOutbox.deliverByIds).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(state.audits[0])).not.toMatch(
      /secret|token|password|nonce|proof/i,
    );
  });

  it('lets an administrator disable enforcement and skips a repeated disable', async () => {
    state.enforceMfa = true;

    const first = await service.disable(admin, 'org-1');
    const second = await service.disable(admin, 'org-1');

    expect(first).toEqual({ ok: true, enforceMfa: false, changed: true });
    expect(second.changed).toBe(false);
    expect(state.audits).toEqual([
      expect.objectContaining({ previous: true, next: false }),
    ]);
  });

  it('rejects a member, a suspended administrator, and a password session', async () => {
    state.role = MembershipRole.MEMBER;
    await expect(service.enable(admin, 'org-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    state.role = MembershipRole.ADMIN;
    state.suspended = true;
    await expect(service.disable(admin, 'org-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    state.suspended = false;
    state.assurance = SessionAssurance.PASSWORD;
    await expect(service.enable(admin, 'org-1')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(state.enforceMfa).toBe(false);
    expect(state.audits).toHaveLength(0);
  });

  it('rejects impersonation and a workspace scheduled for deletion', async () => {
    const impersonated = {
      ...admin,
      impersonation: {
        grantId: 'grant-1',
        platformAdminId: 'staff-1',
        organizationId: 'org-1',
      },
    };
    await expect(service.enable(impersonated, 'org-1')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    state.deletion = true;
    await expect(service.enable(admin, 'org-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(state.audits).toHaveLength(0);
  });

  it('rejects enabling when the actor has no confirmed authenticator', async () => {
    state.totpConfirmedAt = null;

    try {
      await service.enable(admin, 'org-1');
      throw new Error('expected rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        code: 'no_eligible_admin',
      });
    }
    expect(state.enforceMfa).toBe(false);
  });

  it('rejects a missing organization before writing policy', async () => {
    tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('"Organization"')) return Promise.resolve([]);
      if (sql.includes('"Membership"')) {
        return Promise.resolve([
          { role: MembershipRole.ADMIN, suspended: false },
        ]);
      }
      return Promise.resolve([]);
    });

    await expect(service.enable(admin, 'org-1')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(state.audits).toHaveLength(0);
  });

  it('keeps one audit when two enable requests are serialized', async () => {
    const [first, second] = await Promise.all([
      service.enable(admin, 'org-1'),
      service.enable(admin, 'org-1'),
    ]);

    expect([first.changed, second.changed].sort()).toEqual([false, true]);
    expect(state.enforceMfa).toBe(true);
    expect(state.audits).toHaveLength(1);
  });

  it('ends on the last committed policy when enable and disable overlap', async () => {
    await Promise.all([
      service.enable(admin, 'org-1'),
      service.disable(admin, 'org-1'),
    ]);

    expect(state.enforceMfa).toBe(false);
    expect(state.audits.map((row) => row.next)).toEqual([true, false]);
  });

  it('re-reads the administrator role after the user lock', async () => {
    tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('"User"')) {
        state.role = MembershipRole.MEMBER;
        return Promise.resolve([]);
      }
      return answerLocks(strings);
    });

    await expect(service.enable(admin, 'org-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(tx.organization.updateMany).not.toHaveBeenCalled();
    expect(state.enforceMfa).toBe(false);
  });

  it('re-reads the authenticator after the user lock', async () => {
    tx.$queryRaw.mockImplementation((strings: TemplateStringsArray) => {
      const sql = strings.join(' ');
      if (sql.includes('"User"')) {
        state.totpConfirmedAt = null;
        return Promise.resolve([]);
      }
      return answerLocks(strings);
    });

    await expect(service.enable(admin, 'org-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(state.enforceMfa).toBe(false);
    expect(state.audits).toHaveLength(0);
  });
});
