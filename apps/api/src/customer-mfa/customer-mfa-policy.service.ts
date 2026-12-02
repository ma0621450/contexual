import { Injectable, UnauthorizedException } from '@nestjs/common';
import { SessionAssurance } from '@contexual/database';
import { PrismaService } from '../database/prisma.service';

export type CustomerMfaRequirement = {
  requiresMfa: boolean;
  totpConfirmed: boolean;
  enforcedByOrganization: boolean;
  enforcingOrganizationIds: string[];
};

@Injectable()
export class CustomerMfaPolicyService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Current requirement for this user. A confirmed authenticator counts even
   * when no organization forces MFA, because a password-only refresh of an
   * enrolled account would skip the second factor. Organization enforcement
   * counts every non-suspended membership, not only the active organization:
   * one session can switch into any of them.
   */
  async evaluate(userId: string): Promise<CustomerMfaRequirement> {
    const [mfa, memberships] = await Promise.all([
      this.prisma.userMfa.findUnique({
        where: { userId },
        select: { totpConfirmedAt: true },
      }),
      this.prisma.membership.findMany({
        where: {
          userId,
          suspended: false,
          organization: { enforceMfa: true },
        },
        select: { organizationId: true },
      }),
    ]);

    const enforcingOrganizationIds = memberships.map(
      (membership) => membership.organizationId,
    );
    const totpConfirmed = mfa?.totpConfirmedAt != null;

    return {
      requiresMfa: totpConfirmed || enforcingOrganizationIds.length > 0,
      totpConfirmed,
      enforcedByOrganization: enforcingOrganizationIds.length > 0,
      enforcingOrganizationIds,
    };
  }

  /**
   * Gate for an access token and for organization switching.
   * Staff impersonation is exempt: that session already passed platform TOTP,
   * carries no customer refresh token, and is rechecked against its grant.
   * A JWT sessionId is only a pointer. Assurance comes from the RefreshToken row.
   */
  /**
   * Organization entry. The target organization's own flag is checked, and so
   * is every other live membership, because one session can reach all of them.
   * A password or pending credential cannot enter an enforcing organization.
   */
  async assertOrganizationEntry(
    userId: string,
    sessionId: string | undefined,
    organizationId: string,
    options: { impersonated?: boolean } = {},
  ): Promise<void> {
    if (options.impersonated) return;

    const [requirement, organization] = await Promise.all([
      this.evaluate(userId),
      this.prisma.organization.findUnique({
        where: { id: organizationId },
        select: { enforceMfa: true },
      }),
    ]);

    if (organization?.enforceMfa || requirement.requiresMfa) {
      await this.assertVerifiedDatabaseSession(userId, sessionId);
      return;
    }

    await this.assertCurrentSession(userId, sessionId);
  }

  async assertCurrentSession(
    userId: string,
    sessionId: string | undefined,
    options: { impersonated?: boolean } = {},
  ): Promise<void> {
    if (options.impersonated) return;

    const requirement = await this.evaluate(userId);
    if (!requirement.requiresMfa) {
      if (!sessionId) return;
      const pending = await this.prisma.refreshToken.findUnique({
        where: { id: sessionId },
        select: { userId: true, assurance: true },
      });
      if (
        pending &&
        pending.userId === userId &&
        pending.assurance === SessionAssurance.MFA_PENDING
      ) {
        throw new UnauthorizedException('MFA verification is required');
      }
      return;
    }

    await this.assertVerifiedDatabaseSession(userId, sessionId);
  }

  private async assertVerifiedDatabaseSession(
    userId: string,
    sessionId: string | undefined,
  ): Promise<void> {
    if (!sessionId) {
      throw new UnauthorizedException('MFA verification is required');
    }

    const session = await this.prisma.refreshToken.findUnique({
      where: { id: sessionId },
      select: {
        userId: true,
        assurance: true,
        revokedAt: true,
        expiresAt: true,
      },
    });

    if (
      !session ||
      session.userId !== userId ||
      session.revokedAt !== null ||
      session.expiresAt < new Date() ||
      session.assurance !== SessionAssurance.MFA_VERIFIED
    ) {
      throw new UnauthorizedException('MFA verification is required');
    }
  }
}
