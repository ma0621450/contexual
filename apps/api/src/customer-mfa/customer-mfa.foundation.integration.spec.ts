import { SessionAssurance, createPrismaClient } from '@contexual/database';
import { hashPassword, hashRecoveryCode } from '../auth/auth.utils';
import { loadTestDatabaseUrl } from '../test-database';

const databaseUrl = loadTestDatabaseUrl();
const describeWithDatabase = databaseUrl ? describe : describe.skip;

describeWithDatabase('customer MFA schema against PostgreSQL', () => {
  const prisma = createPrismaClient();
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const userId = `mfa-user-${suffix}`;
  const orgId = `mfa-org-${suffix}`;

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: userId,
        email: `${userId}@customer-mfa.test`,
        passwordHash: await hashPassword('correct-horse-battery'),
        name: 'MFA Member',
      },
    });
    await prisma.organization.create({
      data: { id: orgId, name: 'MFA Org', slug: orgId },
    });
    await prisma.membership.create({
      data: { userId, organizationId: orgId },
    });
  });

  afterAll(async () => {
    await prisma.organization.deleteMany({ where: { id: orgId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it('leaves enforcement off and keeps a new refresh token as a normal session', async () => {
    const organization = await prisma.organization.findUniqueOrThrow({
      where: { id: orgId },
    });
    const session = await prisma.refreshToken.create({
      data: {
        userId,
        tokenHash: `hash-${suffix}`,
        expiresAt: new Date('2030-01-01T00:00:00.000Z'),
      },
    });

    expect(organization.enforceMfa).toBe(false);
    expect(session.assurance).toBe(SessionAssurance.PASSWORD);

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { mfa: true, mfaRecoveryCodes: true, refreshTokens: true },
    });
    expect(user.mfa).toBeNull();
    expect(user.mfaRecoveryCodes).toEqual([]);
    expect(user.refreshTokens.map((token) => token.id)).toContain(session.id);
  });

  it('relates encrypted MFA material and hashed recovery codes to the user', async () => {
    const code = 'ABCD-EFGH-IJKL-MNOP';
    await prisma.userMfa.create({
      data: {
        userId,
        totpSecretCiphertext: 'ciphertext-not-the-secret',
        totpSecretIv: 'iv-not-the-secret',
      },
    });
    await prisma.mfaRecoveryCode.create({
      data: { userId, codeHash: hashRecoveryCode(code) },
    });

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { mfa: true, mfaRecoveryCodes: true },
    });

    expect(user.mfa?.userId).toBe(userId);
    expect(user.mfa?.totpConfirmedAt).toBeNull();
    expect(user.mfa?.lastAcceptedTotpStep).toBeNull();
    expect(user.mfa?.totpSecretCiphertext).not.toContain('plaintext-secret');
    expect(user.mfaRecoveryCodes).toHaveLength(1);
    expect(user.mfaRecoveryCodes[0]?.codeHash).toBe(hashRecoveryCode(code));
    expect(user.mfaRecoveryCodes[0]?.codeHash).not.toContain(
      code.replace(/-/g, ''),
    );
    expect(user.mfaRecoveryCodes[0]?.usedAt).toBeNull();
  });
});
