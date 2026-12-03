import type { Prisma } from '@contexual/database';
import { lockUserRow } from '../database/lock-user';

/** Organization row lock, matching invite acceptance's updatedAt touch. */
export async function lockOrganization(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<void> {
  await tx.organization.update({
    where: { id: organizationId },
    data: { updatedAt: new Date() },
  });
}

export async function lockUsersInOrder(
  tx: Prisma.TransactionClient,
  userIds: readonly string[],
): Promise<void> {
  for (const userId of [...new Set(userIds)].sort()) {
    await lockUserRow(tx, userId);
  }
}

export async function lockDomainRow(
  tx: Prisma.TransactionClient,
  domainId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "OrganizationDomain" WHERE "id" = ${domainId} FOR UPDATE
  `;
  return rows.length > 0;
}

export async function lockJoinRequestRow(
  tx: Prisma.TransactionClient,
  requestId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "OrganizationJoinRequest" WHERE "id" = ${requestId} FOR UPDATE
  `;
  return rows.length > 0;
}
