import { randomBytes } from 'crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@contexual/database';
import { hashRecoveryCode } from '../auth/auth.utils';
import { EncryptionService } from '../common/crypto/encryption.service';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../database/prisma.service';
import { RATE_LIMITS } from '../rate-limit/rate-limit.policies';
import { RateLimitService } from '../rate-limit/rate-limit.service';
import {
  buildOtpAuthUrl,
  encodeBase32,
  generateTotpSecret,
  matchingTotpStep,
} from '../platform/totp.util';

const RECOVERY_CODE_COUNT = 8;
const CUSTOMER_TOTP_ISSUER = 'PromplexAI';

type RecoveryWriter = Prisma.TransactionClient | PrismaService;

@Injectable()
export class CustomerMfaService {
  private readonly logger = new Logger(CustomerMfaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly rateLimits: RateLimitService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Creates an encrypted secret, or returns the existing unconfirmed one so a
   * partially finished enrollment can be completed. A confirmed secret is never
   * returned again.
   */
  async beginEnrollment(userId: string): Promise<{
    secret: string;
    otpauthUrl: string;
  }> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const existing = await this.prisma.userMfa.findUnique({
      where: { userId },
    });
    if (existing?.totpConfirmedAt) {
      throw new BadRequestException('Authenticator is already enrolled');
    }

    const secret = existing
      ? this.encryption.decrypt({
          ciphertext: existing.totpSecretCiphertext,
          iv: existing.totpSecretIv,
        })
      : generateTotpSecret();

    if (!existing) {
      const encrypted = this.encryption.encrypt(secret);
      try {
        await this.prisma.userMfa.create({
          data: {
            userId,
            totpSecretCiphertext: encrypted.ciphertext,
            totpSecretIv: encrypted.iv,
          },
        });
      } catch (error) {
        if (!isUniqueConflict(error)) throw error;
        const raced = await this.prisma.userMfa.findUnique({
          where: { userId },
        });
        if (!raced || raced.totpConfirmedAt) {
          throw new BadRequestException('Authenticator is already enrolled');
        }
        const racedSecret = this.encryption.decrypt({
          ciphertext: raced.totpSecretCiphertext,
          iv: raced.totpSecretIv,
        });
        return {
          secret: racedSecret,
          otpauthUrl: buildOtpAuthUrl(
            racedSecret,
            user.email,
            CUSTOMER_TOTP_ISSUER,
          ),
        };
      }
      await this.record(userId, 'customer.mfa_enrollment_started');
    }

    return {
      secret,
      otpauthUrl: buildOtpAuthUrl(secret, user.email, CUSTOMER_TOTP_ISSUER),
    };
  }

  /**
   * Confirms enrollment with the first accepted code and replaces any recovery
   * codes. The plaintext codes are returned once and are not stored.
   * Sign-in uses commitEnrollment inside the pending-session transaction so a
   * failed session does not persist codes the caller never received.
   */
  async confirmEnrollment(
    userId: string,
    code: string,
    ip?: string,
  ): Promise<string[]> {
    await this.reserveTotpAttempt(userId, ip);
    const recoveryCodes = await this.prisma.$transaction((tx) =>
      this.commitEnrollment(tx, userId, code),
    );
    await this.clearTotpFailures(userId);
    await this.record(userId, 'customer.mfa_confirmed', {
      recoveryCodesIssued: RECOVERY_CODE_COUNT,
    });
    return recoveryCodes;
  }

  /** Reserves one user failure slot before the code is checked. */
  async reserveTotpAttempt(userId: string, ip?: string): Promise<void> {
    await this.limitVerification(userId, ip);
  }

  async clearTotpFailures(userId: string): Promise<void> {
    await this.rateLimits.reset(RATE_LIMITS.customerMfaVerifyUser, userId);
  }

  async reserveRecoveryAttempt(userId: string, ip?: string): Promise<void> {
    if (ip) {
      await this.rateLimits.consume(RATE_LIMITS.customerMfaVerifyIp, ip);
    }
    await this.rateLimits.consume(RATE_LIMITS.customerMfaRecoveryUser, userId);
  }

  async clearRecoveryFailures(userId: string): Promise<void> {
    await this.rateLimits.reset(RATE_LIMITS.customerMfaRecoveryUser, userId);
  }

  /**
   * Confirms the secret and stores recovery-code hashes. Throws so the
   * surrounding session transaction rolls the confirmation back.
   */
  async commitEnrollment(
    tx: RecoveryWriter,
    userId: string,
    code: string,
  ): Promise<string[]> {
    const mfa = await tx.userMfa.findUnique({ where: { userId } });
    if (!mfa || mfa.totpConfirmedAt) {
      throw new BadRequestException('Authenticator enrollment is not pending');
    }
    const step = this.acceptedStep(mfa, code);
    if (step === null) {
      throw new BadRequestException('Invalid authentication code');
    }

    const recoveryCodes = newRecoveryCodes();
    const updated = await tx.userMfa.updateMany({
      where: { userId, totpConfirmedAt: null },
      data: {
        totpConfirmedAt: new Date(),
        lastAcceptedTotpStep: step,
      },
    });
    if (updated.count !== 1) {
      throw new BadRequestException('Authenticator enrollment is not pending');
    }
    await this.writeRecoveryCodeSet(tx, userId, recoveryCodes);
    return recoveryCodes;
  }

  /**
   * Advances the replay counter only when this step is still unused.
   * A false result must abort the surrounding transaction.
   */
  async commitTotp(
    tx: RecoveryWriter,
    userId: string,
    code: string,
  ): Promise<boolean> {
    const mfa = await tx.userMfa.findUnique({ where: { userId } });
    if (!mfa?.totpConfirmedAt) return false;
    const step = this.acceptedStep(mfa, code);
    if (step === null) return false;

    const updated = await tx.userMfa.updateMany({
      where: {
        userId,
        totpConfirmedAt: { not: null },
        OR: [
          { lastAcceptedTotpStep: null },
          { lastAcceptedTotpStep: { lt: step } },
        ],
      },
      data: { lastAcceptedTotpStep: step },
    });
    return updated.count === 1;
  }

  /** Consumes one unused code. A false result must abort the transaction. */
  async commitRecoveryCode(
    tx: RecoveryWriter,
    userId: string,
    code: string,
  ): Promise<boolean> {
    const consumed = await tx.mfaRecoveryCode.updateMany({
      where: {
        userId,
        codeHash: hashRecoveryCode(code),
        usedAt: null,
        invalidatedAt: null,
      },
      data: { usedAt: new Date() },
    });
    return consumed.count === 1;
  }

  async issueReplacementCodes(
    tx: RecoveryWriter,
    userId: string,
  ): Promise<string[]> {
    const mfa = await tx.userMfa.findUnique({
      where: { userId },
      select: { totpConfirmedAt: true },
    });
    if (!mfa?.totpConfirmedAt) {
      throw new BadRequestException('Authenticator is not enrolled');
    }
    const codes = newRecoveryCodes();
    await this.writeRecoveryCodeSet(tx, userId, codes);
    return codes;
  }

  async storeRecoveryReveal(
    tx: RecoveryWriter,
    userId: string,
    sessionId: string,
    codes: string[],
  ): Promise<void> {
    const encrypted = this.encryption.encrypt(JSON.stringify(codes));
    await tx.mfaRecoveryReveal.create({
      data: {
        userId,
        sessionId,
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });
  }

  /**
   * Returns the plaintext once for the user and session that enrolled it.
   * A second caller, a different session, or an expired row gets nothing.
   */
  async takeRecoveryReveal(
    userId: string,
    sessionId: string,
  ): Promise<string[] | null> {
    await this.prisma.mfaRecoveryReveal.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.mfaRecoveryReveal.findFirst({
        where: {
          userId,
          sessionId,
          consumedAt: null,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!row) return null;
      const claimed = await tx.mfaRecoveryReveal.updateMany({
        where: { id: row.id, consumedAt: null },
        data: { consumedAt: new Date() },
      });
      if (claimed.count !== 1) return null;
      const plaintext = this.encryption.decrypt({
        ciphertext: row.ciphertext,
        iv: row.iv,
      });
      await tx.mfaRecoveryReveal.delete({ where: { id: row.id } });
      const parsed: unknown = JSON.parse(plaintext);
      if (!Array.isArray(parsed)) return null;
      const codes: string[] = [];
      for (const item of parsed) {
        if (typeof item !== 'string') return null;
        codes.push(item);
      }
      return codes;
    });
  }

  async clearAuthenticator(tx: RecoveryWriter, userId: string): Promise<void> {
    await tx.mfaRecoveryCode.updateMany({
      where: { userId, invalidatedAt: null },
      data: { invalidatedAt: new Date() },
    });
    await tx.userMfa.deleteMany({ where: { userId } });
  }

  async recordAction(
    userId: string,
    action: string,
    details?: Record<string, string | number | boolean>,
  ): Promise<void> {
    await this.record(userId, action, details);
  }

  /**
   * Checks a confirmed authenticator and advances the replay counter only when
   * this step has not been accepted before.
   */
  async verifyTotp(
    userId: string,
    code: string,
    ip?: string,
  ): Promise<boolean> {
    await this.reserveTotpAttempt(userId, ip);
    const accepted = await this.commitTotp(this.prisma, userId, code);
    if (!accepted) return false;
    await this.clearTotpFailures(userId);
    return true;
  }

  /** Invalidates every unused code, then stores hashes for a new set. */
  async replaceRecoveryCodes(userId: string): Promise<string[]> {
    const mfa = await this.prisma.userMfa.findUnique({
      where: { userId },
      select: { totpConfirmedAt: true },
    });
    if (!mfa?.totpConfirmedAt) {
      throw new BadRequestException('Authenticator is not enrolled');
    }

    const codes = newRecoveryCodes();
    await this.prisma.$transaction((tx) =>
      this.writeRecoveryCodeSet(tx, userId, codes),
    );
    await this.record(userId, 'customer.mfa_recovery_codes_replaced', {
      recoveryCodesIssued: RECOVERY_CODE_COUNT,
    });
    return codes;
  }

  /** Marks one unused, current-set code consumed. A second use does nothing. */
  async consumeRecoveryCode(
    userId: string,
    code: string,
    ip?: string,
  ): Promise<boolean> {
    await this.reserveRecoveryAttempt(userId, ip);
    const consumed = await this.commitRecoveryCode(this.prisma, userId, code);
    if (!consumed) return false;

    await this.clearRecoveryFailures(userId);
    await this.record(userId, 'customer.mfa_recovery_code_used');
    return true;
  }

  private acceptedStep(
    mfa: {
      totpSecretCiphertext: string;
      totpSecretIv: string;
      lastAcceptedTotpStep: number | null;
    },
    code: string,
  ): number | null {
    let secret: string;
    try {
      secret = this.encryption.decrypt({
        ciphertext: mfa.totpSecretCiphertext,
        iv: mfa.totpSecretIv,
      });
    } catch {
      return null;
    }

    const step = matchingTotpStep(secret, code);
    if (step === null) return null;
    if (mfa.lastAcceptedTotpStep !== null && step <= mfa.lastAcceptedTotpStep) {
      return null;
    }
    return step;
  }

  private async writeRecoveryCodeSet(
    tx: RecoveryWriter,
    userId: string,
    codes: string[],
  ): Promise<void> {
    await tx.mfaRecoveryCode.updateMany({
      where: { userId, usedAt: null, invalidatedAt: null },
      data: { invalidatedAt: new Date() },
    });
    await tx.mfaRecoveryCode.createMany({
      data: codes.map((code) => ({
        userId,
        codeHash: hashRecoveryCode(code),
      })),
    });
  }

  /**
   * The user bucket is incremented in the same statement that enforces the
   * limit. A later, separate increment would let concurrent failures pass.
   * The counter is cleared only after the code and session both succeed.
   */
  private async limitVerification(userId: string, ip?: string): Promise<void> {
    if (ip) {
      await this.rateLimits.consume(RATE_LIMITS.customerMfaVerifyIp, ip);
    }
    await this.rateLimits.consume(RATE_LIMITS.customerMfaVerifyUser, userId);
  }

  private async record(
    userId: string,
    action: string,
    details?: Record<string, string | number | boolean>,
  ): Promise<void> {
    const organizationId = await this.auditOrganizationId(userId);
    if (!organizationId) {
      this.logger.warn(
        `No organization available for customer MFA audit "${action}"`,
      );
      return;
    }
    await this.audit.record({
      organizationId,
      actorId: userId,
      action,
      details,
    });
  }

  private async auditOrganizationId(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        activeOrganizationId: true,
        memberships: {
          where: { suspended: false },
          select: { organizationId: true },
          take: 1,
        },
      },
    });
    return (
      user?.activeOrganizationId ?? user?.memberships[0]?.organizationId ?? null
    );
  }
}

function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const raw = encodeBase32(randomBytes(10));
    return raw.match(/.{1,4}/g)?.join('-') ?? raw;
  });
}

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}
