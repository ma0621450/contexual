import type { Prisma } from '@contexual/database';

/**
 * Serializes account-wide MFA changes with membership inserts for this user.
 * Both sides lock the same user row, so a join cannot appear after the MFA
 * reset has read memberships and before it commits.
 */
export async function lockUserRow(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`;
}
