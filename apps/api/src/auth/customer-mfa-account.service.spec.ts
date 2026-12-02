import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { MembershipRole } from '@contexual/database';
import * as bcrypt from 'bcryptjs';
import { CustomerMfaAccountService } from './customer-mfa-account.service';
import type { AuthUser } from './auth.types';

const passwordHash = bcrypt.hashSync('correct-password', 4);

function admin(): AuthUser {
  return {
    id: 'admin-1',
    email: 'admin@example.com',
    name: 'Admin',
    emailVerifiedAt: new Date(),
    sessionVersion: 1,
    activeOrganizationId: 'org-1',
    memberships: [
      {
        id: 'm-admin',
        organizationId: 'org-1',
        role: MembershipRole.ADMIN,
        suspended: false,
      },
    ],
    sessionId: 'admin-session',
  };
}

describe('CustomerMfaAccountService', () => {
  const tx = {
    user: { update: jest.fn(), findUnique: jest.fn() },
    refreshToken: { updateMany: jest.fn() },
    membership: { findMany: jest.fn() },
    mfaGoogleReauthProof: { updateMany: jest.fn() },
    auditOutbox: { create: jest.fn() },
    $queryRaw: jest.fn(),
  };
  const prisma = {
    user: { findUnique: jest.fn() },
    userMfa: { findUnique: jest.fn() },
    organization: { update: jest.fn() },
    $transaction: jest.fn((callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    ),
  };
  const users = {
    findPasswordHash: jest.fn(() => Promise.resolve(passwordHash)),
  };
  const customerMfa = {
    reserveTotpAttempt: jest.fn(),
    clearTotpFailures: jest.fn(),
    reserveRecoveryAttempt: jest.fn(),
    clearRecoveryFailures: jest.fn(),
    commitTotp: jest.fn(() => Promise.resolve(true)),
    commitRecoveryCode: jest.fn(() => Promise.resolve(true)),
    clearAuthenticator: jest.fn(),
    issueReplacementCodes: jest.fn(() => Promise.resolve(['new-code'])),
    recordAction: jest.fn(),
  };
  const cookies = { clearAuthCookies: jest.fn() };
  const mail = {
    sendMfaDisabledNotice: jest.fn(),
    sendMfaResetNotice: jest.fn(),
  };
  const auditOutbox = {
    noteNotification: jest.fn(),
    deliverByIds: jest.fn(),
  };
  const service = new CustomerMfaAccountService(
    prisma as never,
    users as never,
    customerMfa as never,
    cookies as never,
    mail as never,
    auditOutbox as never,
  );
  const response = {} as never;

  beforeEach(() => {
    jest.clearAllMocks();
    tx.membership.findMany.mockReset();
    tx.membership.findMany.mockResolvedValue([]);
    users.findPasswordHash.mockResolvedValue(passwordHash);
    prisma.user.findUnique.mockResolvedValue({
      hasChosenPassword: true,
      googleSub: null,
    });
    tx.mfaGoogleReauthProof.updateMany.mockResolvedValue({ count: 1 });
    tx.auditOutbox.create.mockImplementation(
      ({ data }: { data: { idempotencyKey: string } }) =>
        Promise.resolve({ id: data.idempotencyKey }),
    );
    prisma.userMfa.findUnique.mockResolvedValue(null);
    customerMfa.commitTotp.mockResolvedValue(true);
    customerMfa.commitRecoveryCode.mockResolvedValue(true);
    customerMfa.issueReplacementCodes.mockResolvedValue(['new-code']);
  });

  it('disables MFA only after the password and a current factor, then revokes sessions', async () => {
    const user = admin();

    await expect(
      service.disable(
        user,
        { currentPassword: 'wrong', code: '123456', method: 'totp' },
        '127.0.0.1',
        response,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(prisma.$transaction).not.toHaveBeenCalled();

    const result = await service.disable(
      user,
      { currentPassword: 'correct-password', code: '123456', method: 'totp' },
      '127.0.0.1',
      response,
    );

    expect(result.disabled).toBe(true);
    expect(result.requiresLogin).toBe(true);
    expect(customerMfa.clearAuthenticator).toHaveBeenCalledWith(tx, 'admin-1');
    expect(tx.refreshToken.updateMany).toHaveBeenCalled();
    expect(tx.user.update).toHaveBeenCalled();
    expect(cookies.clearAuthCookies).toHaveBeenCalledWith(response);
    expect(mail.sendMfaDisabledNotice).toHaveBeenCalled();
    expect(customerMfa.recordAction).toHaveBeenCalledWith(
      'admin-1',
      'customer.mfa_disabled',
    );
    expect(prisma.organization.update).not.toHaveBeenCalled();
  });

  it('does not replace recovery codes when the factor proof fails', async () => {
    customerMfa.commitTotp.mockResolvedValue(false);

    await expect(
      service.replaceRecoveryCodes(
        admin(),
        { currentPassword: 'correct-password', code: '000000', method: 'totp' },
        '127.0.0.1',
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(customerMfa.issueReplacementCodes).not.toHaveBeenCalled();
    expect(customerMfa.clearTotpFailures).not.toHaveBeenCalled();
  });

  function targetIn(organizations: Array<{ id: string; name: string }>) {
    tx.user.findUnique.mockImplementation(
      ({ where }: { where: { email?: string } }) => {
        if (where.email === 'member@example.com') {
          return Promise.resolve({
            id: 'member-1',
            email: 'member@example.com',
            name: 'Member',
          });
        }
        if (where.email === 'admin@example.com') {
          return Promise.resolve({
            id: 'admin-1',
            email: 'admin@example.com',
            name: 'Admin',
          });
        }
        return Promise.resolve(null);
      },
    );
    tx.membership.findMany.mockImplementation(
      ({
        where,
      }: {
        where: {
          userId: string;
          role?: string;
          suspended?: boolean;
        };
      }) => {
        if (where.userId === 'member-1') {
          if (where.role !== undefined) return Promise.resolve([]);
          return Promise.resolve(
            organizations.map((organization) => ({
              organizationId: organization.id,
              organization: { name: organization.name },
            })),
          );
        }
        const actor = admin().memberships.filter(
          (membership) =>
            organizations.some(
              (organization) => organization.id === membership.organizationId,
            ) &&
            (where.role === undefined || membership.role === where.role) &&
            (where.suspended === undefined ||
              membership.suspended === where.suspended),
        );
        return Promise.resolve(
          actor.map((membership) => ({
            organizationId: membership.organizationId,
          })),
        );
      },
    );
  }

  it('lets an organization admin reset a teammate and refuses a member', async () => {
    targetIn([{ id: 'org-1', name: 'Acme' }]);

    const member: AuthUser = {
      ...admin(),
      id: 'member-2',
      memberships: [
        {
          id: 'm-member',
          organizationId: 'org-1',
          role: MembershipRole.MEMBER,
          suspended: false,
        },
      ],
    };
    await expect(
      service.resetMember(member, 'member@example.com', 'correct-password'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();

    const impersonated = {
      ...admin(),
      impersonation: {
        grantId: 'grant-1',
        platformAdminId: 'staff-1',
        organizationId: 'org-1',
      },
    };
    await expect(
      service.resetMember(
        impersonated,
        'member@example.com',
        'correct-password',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const result = await service.resetMember(
      admin(),
      'Member@Example.com',
      'correct-password',
    );

    expect(result.reset).toBe(true);
    expect(customerMfa.clearAuthenticator).toHaveBeenCalledWith(tx, 'member-1');
    const revoked = tx.refreshToken.updateMany.mock.calls[0] as
      | [{ where: { userId: string }; data: { revokedAt: Date } }]
      | undefined;
    expect(revoked?.[0].where.userId).toBe('member-1');
    expect(revoked?.[0].data.revokedAt).toBeInstanceOf(Date);
    expect(mail.sendMfaResetNotice).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'member@example.com',
        organizationNames: ['Acme'],
        actorName: 'Admin',
      }),
    );
    const outbox = tx.auditOutbox.create.mock.calls[0] as
      | [
          {
            data: {
              organizationId: string;
              actorId: string;
              details: {
                targetUserId: string;
                reset: boolean;
                notified: boolean;
              };
              runAfter: Date;
            };
          },
        ]
      | undefined;
    expect(outbox?.[0].data.organizationId).toBe('org-1');
    expect(outbox?.[0].data.actorId).toBe('admin-1');
    expect(outbox?.[0].data.details.targetUserId).toBe('member-1');
    expect(outbox?.[0].data.details.reset).toBe(true);
    expect(outbox?.[0].data.details.notified).toBe(false);
    expect(outbox?.[0].data.runAfter.getTime()).toBeGreaterThan(Date.now());
    const noted = auditOutbox.noteNotification.mock.calls[0] as
      | [string[], boolean]
      | undefined;
    expect(noted?.[0]).toHaveLength(1);
    expect(noted?.[1]).toBe(true);
    expect(auditOutbox.deliverByIds).toHaveBeenCalled();
    expect(prisma.organization.update).not.toHaveBeenCalled();
  });

  it('does not let an admin reset their own authenticator through the teammate path', async () => {
    targetIn([]);
    tx.user.findUnique.mockResolvedValue({
      id: 'admin-1',
      email: 'admin@example.com',
      name: 'Admin',
    });

    await expect(
      service.resetMember(admin(), 'admin@example.com', 'correct-password'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(customerMfa.clearAuthenticator).not.toHaveBeenCalled();
  });

  function stageMemberships(
    targetOrganizations: Array<{ id: string; name: string }>,
    actorMemberships: AuthUser['memberships'],
    extraAfterLock?: { id: string; name: string },
  ) {
    let locked = false;
    tx.$queryRaw.mockImplementation(() => {
      locked = true;
      return Promise.resolve([]);
    });
    tx.user.findUnique.mockResolvedValue({
      id: 'member-1',
      email: 'member@example.com',
      name: 'Member',
    });
    tx.membership.findMany.mockImplementation(
      ({
        where,
      }: {
        where: { userId: string; role?: string; suspended?: boolean };
      }) => {
        const organizations = [...targetOrganizations];
        if (locked && extraAfterLock) organizations.push(extraAfterLock);
        if (where.userId === 'member-1') {
          if (where.role !== undefined) return Promise.resolve([]);
          return Promise.resolve(
            organizations.map((organization) => ({
              organizationId: organization.id,
              organization: { name: organization.name },
            })),
          );
        }
        return Promise.resolve(
          actorMemberships
            .filter((membership) =>
              organizations.some(
                (organization) => organization.id === membership.organizationId,
              ),
            )
            .filter(
              (membership) =>
                where.role === undefined || membership.role === where.role,
            )
            .filter(
              (membership) =>
                where.suspended === undefined ||
                membership.suspended === where.suspended,
            )
            .map((membership) => ({
              organizationId: membership.organizationId,
            })),
        );
      },
    );
  }

  it('rejects an admin who does not administer every organization the member belongs to', async () => {
    stageMemberships(
      [
        { id: 'org-1', name: 'Acme' },
        { id: 'org-2', name: 'Beta' },
      ],
      admin().memberships,
    );

    await expect(
      service.resetMember(admin(), 'member@example.com', 'correct-password'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(customerMfa.clearAuthenticator).not.toHaveBeenCalled();
    expect(tx.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(tx.auditOutbox.create).not.toHaveBeenCalled();
  });

  it('resets the account when the admin is active in every affected organization', async () => {
    const actor = admin();
    actor.memberships = [
      ...actor.memberships,
      {
        id: 'm-admin-2',
        organizationId: 'org-2',
        role: MembershipRole.ADMIN,
        suspended: false,
      },
    ];
    stageMemberships(
      [
        { id: 'org-1', name: 'Acme' },
        { id: 'org-2', name: 'Beta' },
      ],
      actor.memberships,
    );

    const result = await service.resetMember(
      actor,
      'member@example.com',
      'correct-password',
    );

    expect(result.reset).toBe(true);
    expect(mail.sendMfaResetNotice).toHaveBeenCalledWith(
      expect.objectContaining({ organizationNames: ['Acme', 'Beta'] }),
    );
    expect(tx.auditOutbox.create).toHaveBeenCalledTimes(2);
  });

  it('does not treat a suspended administrator membership as authority', async () => {
    const actor = admin();
    actor.memberships = [
      ...actor.memberships,
      {
        id: 'm-admin-2',
        organizationId: 'org-2',
        role: MembershipRole.ADMIN,
        suspended: true,
      },
    ];
    stageMemberships(
      [
        { id: 'org-1', name: 'Acme' },
        { id: 'org-2', name: 'Beta' },
      ],
      actor.memberships,
    );

    await expect(
      service.resetMember(actor, 'member@example.com', 'correct-password'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(customerMfa.clearAuthenticator).not.toHaveBeenCalled();
  });

  it('includes a suspended target membership and sees a membership that arrives before the lock is released', async () => {
    stageMemberships([{ id: 'org-1', name: 'Acme' }], admin().memberships, {
      id: 'org-2',
      name: 'Beta',
    });

    await expect(
      service.resetMember(admin(), 'member@example.com', 'correct-password'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(customerMfa.clearAuthenticator).not.toHaveBeenCalled();
  });

  it('requires a fresh Google proof and a current code for an account without a chosen password', async () => {
    prisma.user.findUnique.mockResolvedValue({
      hasChosenPassword: false,
      googleSub: 'google-sub',
    });

    await expect(
      service.disable(
        admin(),
        { code: '123456', method: 'totp' },
        '127.0.0.1',
        response,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(customerMfa.clearAuthenticator).not.toHaveBeenCalled();

    tx.mfaGoogleReauthProof.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.disable(
        admin(),
        { code: '123456', method: 'totp' },
        '127.0.0.1',
        response,
        'expired-or-other-user',
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    tx.mfaGoogleReauthProof.updateMany.mockResolvedValue({ count: 1 });
    customerMfa.commitTotp.mockResolvedValue(false);
    await expect(
      service.disable(
        admin(),
        { code: '000000', method: 'totp' },
        '127.0.0.1',
        response,
        'fresh-proof',
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(customerMfa.clearAuthenticator).not.toHaveBeenCalled();

    customerMfa.commitTotp.mockResolvedValue(true);
    const result = await service.disable(
      admin(),
      { code: '123456', method: 'totp' },
      '127.0.0.1',
      response,
      'fresh-proof',
    );
    expect(result.disabled).toBe(true);
    const proofCall = tx.mfaGoogleReauthProof.updateMany.mock.calls[0] as
      | [{ where: { userId: string; purpose: string; consumedAt: null } }]
      | undefined;
    expect(proofCall?.[0].where.userId).toBe('admin-1');
    expect(proofCall?.[0].where.purpose).toBe('mfa');
    expect(proofCall?.[0].where.consumedAt).toBeNull();
  });

  it('sees an administrator downgrade that lands before the membership lock is released', async () => {
    let locked = false;
    tx.$queryRaw.mockImplementation(() => {
      locked = true;
      return Promise.resolve([]);
    });
    tx.user.findUnique.mockResolvedValue({
      id: 'member-1',
      email: 'member@example.com',
      name: 'Member',
    });
    tx.membership.findMany.mockImplementation(
      ({ where }: { where: { userId: string } }) => {
        if (where.userId === 'member-1') {
          if ('role' in where && where.role !== undefined) {
            return Promise.resolve([]);
          }
          return Promise.resolve([
            {
              organizationId: 'org-1',
              organization: { name: 'Acme' },
            },
          ]);
        }
        if (!locked) {
          return Promise.resolve([{ organizationId: 'org-1' }]);
        }
        return Promise.resolve([]);
      },
    );

    await expect(
      service.resetMember(admin(), 'member@example.com', 'correct-password'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(customerMfa.clearAuthenticator).not.toHaveBeenCalled();
    expect(tx.auditOutbox.create).not.toHaveBeenCalled();
  });

  it('chooses a password for an ambiguous Google-linked account without disabling MFA', async () => {
    prisma.user.findUnique.mockResolvedValue({ googleSub: 'google-sub' });
    prisma.userMfa.findUnique.mockResolvedValue({
      totpConfirmedAt: new Date(),
    });

    await expect(
      service.choosePassword(
        admin(),
        { newPassword: 'fresh-password' },
        '127.0.0.1',
        response,
        'setup-proof',
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(tx.user.update).not.toHaveBeenCalled();

    tx.mfaGoogleReauthProof.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service.choosePassword(
        admin(),
        { newPassword: 'fresh-password', code: '123456', method: 'totp' },
        '127.0.0.1',
        response,
        'mfa-proof',
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    tx.mfaGoogleReauthProof.updateMany.mockResolvedValue({ count: 1 });
    const result = await service.choosePassword(
      admin(),
      { newPassword: 'fresh-password', code: '123456', method: 'totp' },
      '127.0.0.1',
      response,
      'setup-proof',
    );
    expect(result.requiresLogin).toBe(true);
    expect(customerMfa.clearAuthenticator).not.toHaveBeenCalled();
    const passwordUpdate = tx.user.update.mock.calls[0] as
      | [{ data: { hasChosenPassword: boolean } }]
      | undefined;
    expect(passwordUpdate?.[0].data.hasChosenPassword).toBe(true);
    const proof = tx.mfaGoogleReauthProof.updateMany.mock.calls.at(-1) as
      | [{ where: { purpose: string } }]
      | undefined;
    expect(proof?.[0].where.purpose).toBe('password_setup');
  });
});
