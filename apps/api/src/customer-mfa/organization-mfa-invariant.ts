import { ConflictException } from '@nestjs/common';
import { MembershipRole, type Prisma } from '@contexual/database';

/**
 * Organization MFA eligibility. Callers lock user rows first, then memberships,
 * then call this helper, which locks organization rows in id order and re-reads
 * enforcement. It never changes Organization.enforceMfa.
 */
export async function lockOrganizations(
  tx: Prisma.TransactionClient,
  organizationIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(organizationIds)].sort();
  for (const id of ids) {
    await tx.$queryRaw`
      SELECT "id" FROM "Organization" WHERE "id" = ${id} FOR UPDATE
    `;
  }
}

/**
 * Authenticator removal applies to every organization where this person is an
 * active administrator. The caller already holds that user's row lock.
 */
export async function assertAuthenticatorRemovalAllowed(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  const memberships = await tx.membership.findMany({
    where: {
      userId,
      role: MembershipRole.ADMIN,
      suspended: false,
    },
    select: { organizationId: true },
  });
  const organizationIds = (memberships ?? []).map((row) => row.organizationId);
  if (organizationIds.length === 0) return;

  await lockOrganizations(tx, organizationIds);
  const confirmed = await hasConfirmedAuthenticator(tx, userId);
  for (const organizationId of [...organizationIds].sort()) {
    await assertDeparture(tx, organizationId, userId, confirmed);
  }
}

/**
 * Role downgrade, suspension, removal, or leaving. The caller already holds
 * the departing user's row lock.
 */
export async function assertAdminDepartureAllowed(
  tx: Prisma.TransactionClient,
  organizationId: string,
  userId: string,
): Promise<void> {
  await lockOrganizations(tx, [organizationId]);
  const confirmed = await hasConfirmedAuthenticator(tx, userId);
  await assertDeparture(tx, organizationId, userId, confirmed);
}

/**
 * Admin transfer. The caller already holds both user row locks, in id order.
 * The incoming administrator counts only when that person already has a
 * confirmed authenticator.
 */
export async function assertAdminTransferAllowed(
  tx: Prisma.TransactionClient,
  organizationId: string,
  fromUserId: string,
  toUserId: string,
): Promise<void> {
  await lockOrganizations(tx, [organizationId]);
  const organization = await tx.organization.findUnique({
    where: { id: organizationId },
    select: { enforceMfa: true },
  });
  if (!organization?.enforceMfa) return;

  const [fromConfirmed, toConfirmed, others] = await Promise.all([
    hasConfirmedAuthenticator(tx, fromUserId),
    hasConfirmedAuthenticator(tx, toUserId),
    countOtherEligibleAdmins(tx, organizationId, [fromUserId, toUserId]),
  ]);
  const current = others + (fromConfirmed ? 1 : 0);
  if (current < 1) rejectInvariant(organizationId, true);
  if (others + (toConfirmed ? 1 : 0) < 1)
    rejectInvariant(organizationId, false);
}

async function assertDeparture(
  tx: Prisma.TransactionClient,
  organizationId: string,
  userId: string,
  userConfirmed: boolean,
): Promise<void> {
  const organization = await tx.organization.findUnique({
    where: { id: organizationId },
    select: { enforceMfa: true },
  });
  if (!organization?.enforceMfa) return;

  const others = await countOtherEligibleAdmins(tx, organizationId, [userId]);
  if (userConfirmed && others < 1) rejectInvariant(organizationId, false);
  if (!userConfirmed && others < 1) rejectInvariant(organizationId, true);
}

async function hasConfirmedAuthenticator(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<boolean> {
  const mfa = await tx.userMfa.findUnique({
    where: { userId },
    select: { totpConfirmedAt: true },
  });
  return mfa?.totpConfirmedAt != null;
}

async function countOtherEligibleAdmins(
  tx: Prisma.TransactionClient,
  organizationId: string,
  excludedUserIds: string[],
): Promise<number> {
  return tx.membership.count({
    where: {
      organizationId,
      role: MembershipRole.ADMIN,
      suspended: false,
      userId: { notIn: excludedUserIds },
      user: { mfa: { totpConfirmedAt: { not: null } } },
    },
  });
}

function rejectInvariant(
  organizationId: string,
  alreadyInvalid: boolean,
): never {
  throw new ConflictException({
    code: 'organization_mfa_invariant',
    organizationId,
    alreadyInvalid,
    message: alreadyInvalid
      ? 'This workspace already requires MFA and has no administrator with a confirmed authenticator. Enforcement was not changed. An active administrator must confirm an authenticator. If nobody can sign in, an operator may set Organization.enforceMfa to false for that workspace after reviewing it.'
      : 'MFA enforcement must keep at least one active administrator with a confirmed authenticator. Enforcement was not changed.',
  });
}
