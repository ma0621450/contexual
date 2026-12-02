import { UnauthorizedException } from '@nestjs/common';
import { SessionAssurance } from '@contexual/database';
import { CustomerMfaPolicyService } from './customer-mfa-policy.service';

describe('CustomerMfaPolicyService', () => {
  const prisma = {
    userMfa: { findUnique: jest.fn() },
    membership: { findMany: jest.fn() },
    refreshToken: { findUnique: jest.fn() },
    organization: { findUnique: jest.fn() },
  };
  const service = new CustomerMfaPolicyService(prisma as never);

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.userMfa.findUnique.mockResolvedValue(null);
    prisma.membership.findMany.mockResolvedValue([]);
  });

  it('does not require MFA when enforcement is off and no authenticator is confirmed', async () => {
    await expect(service.evaluate('user-1')).resolves.toEqual({
      requiresMfa: false,
      totpConfirmed: false,
      enforcedByOrganization: false,
      enforcingOrganizationIds: [],
    });

    expect(prisma.membership.findMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        suspended: false,
        organization: { enforceMfa: true },
      },
      select: { organizationId: true },
    });
  });

  it('requires MFA for every non-suspended membership of an enforcing organization', async () => {
    prisma.membership.findMany.mockResolvedValue([
      { organizationId: 'org-enforced' },
    ]);

    await expect(service.evaluate('user-1')).resolves.toMatchObject({
      requiresMfa: true,
      totpConfirmed: false,
      enforcedByOrganization: true,
      enforcingOrganizationIds: ['org-enforced'],
    });
  });

  it('requires MFA after the user confirms an authenticator', async () => {
    prisma.userMfa.findUnique.mockResolvedValue({
      totpConfirmedAt: new Date(),
    });

    await expect(service.evaluate('user-1')).resolves.toMatchObject({
      requiresMfa: true,
      totpConfirmed: true,
      enforcedByOrganization: false,
    });
  });

  it('allows a legacy session that has no refresh-token pointer while MFA is off', async () => {
    await expect(
      service.assertCurrentSession('user-1', undefined),
    ).resolves.toBeUndefined();
    expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();
  });

  it('rejects an MFA-pending credential even when no organization enforces MFA', async () => {
    prisma.refreshToken.findUnique.mockResolvedValue({
      userId: 'user-1',
      assurance: SessionAssurance.MFA_PENDING,
    });

    await expect(
      service.assertCurrentSession('user-1', 'session-1'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('rejects a normal session when policy requires MFA', async () => {
    prisma.membership.findMany.mockResolvedValue([
      { organizationId: 'org-enforced' },
    ]);
    prisma.refreshToken.findUnique.mockResolvedValue({
      userId: 'user-1',
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(
      service.assertCurrentSession('user-1', 'session-1'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('accepts the database row only when that session is MFA-verified', async () => {
    prisma.userMfa.findUnique.mockResolvedValue({
      totpConfirmedAt: new Date(),
    });
    prisma.refreshToken.findUnique.mockResolvedValue({
      userId: 'user-1',
      assurance: SessionAssurance.MFA_VERIFIED,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(
      service.assertCurrentSession('user-1', 'session-1'),
    ).resolves.toBeUndefined();
  });

  it('rejects a password session when the target organization enforces MFA', async () => {
    prisma.organization.findUnique.mockResolvedValue({ enforceMfa: true });
    prisma.refreshToken.findUnique.mockResolvedValue({
      userId: 'user-1',
      assurance: SessionAssurance.PASSWORD,
      revokedAt: null,
      expiresAt: new Date(Date.now() + 60_000),
    });

    await expect(
      service.assertOrganizationEntry('user-1', 'session-1', 'org-enforced'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('allows a normal session to enter an organization that does not enforce MFA', async () => {
    prisma.organization.findUnique.mockResolvedValue({ enforceMfa: false });

    await expect(
      service.assertOrganizationEntry('user-1', undefined, 'org-open'),
    ).resolves.toBeUndefined();
  });

  it('picks up an enforcing membership that was created after an earlier check', async () => {
    await expect(service.evaluate('user-1')).resolves.toMatchObject({
      requiresMfa: false,
      enforcingOrganizationIds: [],
    });

    prisma.membership.findMany.mockResolvedValue([
      { organizationId: 'org-enforced' },
    ]);

    await expect(service.evaluate('user-1')).resolves.toMatchObject({
      requiresMfa: true,
      enforcingOrganizationIds: ['org-enforced'],
    });
  });

  it('requires MFA when any active membership enforces it', async () => {
    prisma.membership.findMany.mockResolvedValue([
      { organizationId: 'org-open' },
      { organizationId: 'org-enforced' },
    ]);

    await expect(service.evaluate('user-1')).resolves.toMatchObject({
      requiresMfa: true,
      enforcedByOrganization: true,
      enforcingOrganizationIds: ['org-open', 'org-enforced'],
    });
  });

  it('asks the database to ignore suspended memberships', async () => {
    await service.evaluate('user-1');

    expect(prisma.membership.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ suspended: false }) as object,
      }),
    );
  });

  it('allows a staff impersonation session to enter an enforcing organization', async () => {
    prisma.organization.findUnique.mockResolvedValue({ enforceMfa: true });

    await expect(
      service.assertOrganizationEntry('user-1', undefined, 'org-enforced', {
        impersonated: true,
      }),
    ).resolves.toBeUndefined();
    expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();
  });

  it('does not apply customer MFA to a staff impersonation session', async () => {
    prisma.membership.findMany.mockResolvedValue([
      { organizationId: 'org-enforced' },
    ]);

    await expect(
      service.assertCurrentSession('user-1', undefined, { impersonated: true }),
    ).resolves.toBeUndefined();
    expect(prisma.refreshToken.findUnique).not.toHaveBeenCalled();
  });
});
