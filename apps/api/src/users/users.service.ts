import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import {
  getActiveMembership,
  type AuthUser,
  type AuthUserWithPassword,
} from '../auth/auth.types';
import {
  hashOtp,
  hashPasswordResetToken,
  OTP_EXPIRY_MINUTES,
  PASSWORD_RESET_EXPIRY_HOURS,
} from '../auth/auth.utils';

const MEMBERSHIP_SELECT = {
  select: {
    id: true,
    organizationId: true,
    role: true,
    suspended: true,
    activeClientId: true,
  },
} as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async findByEmailWithMemberships(
    email: string,
  ): Promise<AuthUserWithPassword | null> {
    return this.prisma.user.findUnique({
      where: { email: email.toLowerCase() },
      include: { memberships: MEMBERSHIP_SELECT },
    });
  }

  async findByGoogleSub(googleSub: string): Promise<AuthUser | null> {
    return this.prisma.user.findUnique({
      where: { googleSub },
      include: { memberships: MEMBERSHIP_SELECT },
    });
  }

  async findByIdWithMemberships(userId: string): Promise<AuthUser | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      include: { memberships: MEMBERSHIP_SELECT },
    });
  }

  async findByIdWithMembershipsOrThrow(userId: string): Promise<AuthUser> {
    return this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { memberships: MEMBERSHIP_SELECT },
    });
  }

  async createUser(
    name: string,
    email: string,
    passwordHash: string,
  ): Promise<AuthUser> {
    const normalizedEmail = email.toLowerCase();
    const existing = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException('An account with this email already exists');
    }

    return this.prisma.user.create({
      data: { name, email: normalizedEmail, passwordHash },
      include: { memberships: MEMBERSHIP_SELECT },
    });
  }

  async createGoogleUser(
    name: string,
    email: string,
    passwordHash: string,
    googleSub: string,
  ): Promise<AuthUser> {
    return this.prisma.user.create({
      data: {
        name,
        email: email.toLowerCase(),
        passwordHash,
        googleSub,
        hasChosenPassword: false,
        emailVerifiedAt: new Date(),
      },
      include: { memberships: MEMBERSHIP_SELECT },
    });
  }

  async linkGoogleAccount(
    userId: string,
    googleSub: string,
    verifyEmail: boolean,
  ): Promise<AuthUser> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        googleSub,
        ...(verifyEmail
          ? {
              emailVerifiedAt: new Date(),
              emailVerificationOtpHash: null,
              emailVerificationOtpExpiresAt: null,
              emailVerificationOtpSentAt: null,
            }
          : {}),
      },
    });
    return this.findByIdWithMembershipsOrThrow(userId);
  }

  async markEmailVerified(userId: string): Promise<AuthUser> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        emailVerifiedAt: new Date(),
        emailVerificationOtpHash: null,
        emailVerificationOtpExpiresAt: null,
        emailVerificationOtpSentAt: null,
      },
    });

    return this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { memberships: MEMBERSHIP_SELECT },
    });
  }

  async setEmailVerificationOtp(userId: string, otp: string): Promise<void> {
    const expiresAt = new Date();
    expiresAt.setMinutes(expiresAt.getMinutes() + OTP_EXPIRY_MINUTES);

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        emailVerificationOtpHash: hashOtp(otp),
        emailVerificationOtpExpiresAt: expiresAt,
        emailVerificationOtpSentAt: new Date(),
      },
    });
  }

  async findForOtpVerification(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        emailVerificationOtpHash: true,
        emailVerificationOtpExpiresAt: true,
        emailVerificationOtpSentAt: true,
      },
    });
  }

  async findByEmailForPasswordReset(email: string) {
    return this.prisma.user.findUnique({
      where: { email: email.toLowerCase() },
      select: { id: true, email: true, name: true },
    });
  }

  async setPasswordResetToken(userId: string, token: string): Promise<void> {
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + PASSWORD_RESET_EXPIRY_HOURS);

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordResetTokenHash: hashPasswordResetToken(token),
        passwordResetTokenExpiresAt: expiresAt,
      },
    });
  }

  async findByPasswordResetToken(token: string) {
    return this.prisma.user.findFirst({
      where: {
        passwordResetTokenHash: hashPasswordResetToken(token),
        passwordResetTokenExpiresAt: { gt: new Date() },
      },
      select: { id: true },
    });
  }

  async updatePassword(userId: string, passwordHash: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        passwordHash,
        hasChosenPassword: true,
        passwordResetTokenHash: null,
        passwordResetTokenExpiresAt: null,
        sessionVersion: { increment: 1 },
      },
    });
  }

  async updateName(userId: string, name: string): Promise<AuthUser> {
    return this.prisma.user.update({
      where: { id: userId },
      data: { name },
      include: { memberships: MEMBERSHIP_SELECT },
    });
  }

  async findPasswordHash(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { passwordHash: true },
    });
    return user?.passwordHash ?? null;
  }

  async getAvatarMeta(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        avatarStorageKey: true,
        avatarContentType: true,
      },
    });
  }

  async setAvatar(
    userId: string,
    avatarStorageKey: string,
    avatarContentType: string,
  ): Promise<AuthUser> {
    return this.prisma.user.update({
      where: { id: userId },
      data: { avatarStorageKey, avatarContentType },
      include: { memberships: MEMBERSHIP_SELECT },
    });
  }

  async clearAvatar(userId: string): Promise<{
    previousKey: string | null;
    user: AuthUser;
  }> {
    const existing = await this.getAvatarMeta(userId);
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { avatarStorageKey: null, avatarContentType: null },
      include: { memberships: MEMBERSHIP_SELECT },
    });
    return { previousKey: existing?.avatarStorageKey ?? null, user };
  }

  async getMemoryPreferences(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        generateMemoryFromChats: true,
        includeSensitiveTopicsInMemory: true,
      },
    });
    return {
      generateMemoryFromChats: user.generateMemoryFromChats,
      includeSensitiveTopicsInMemory: user.includeSensitiveTopicsInMemory,
    };
  }

  async updateMemoryPreferences(
    userId: string,
    input: {
      generateMemoryFromChats?: boolean;
      includeSensitiveTopicsInMemory?: boolean;
    },
  ) {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(input.generateMemoryFromChats !== undefined
          ? { generateMemoryFromChats: input.generateMemoryFromChats }
          : {}),
        ...(input.includeSensitiveTopicsInMemory !== undefined
          ? {
              includeSensitiveTopicsInMemory:
                input.includeSensitiveTopicsInMemory,
            }
          : {}),
      },
      select: {
        generateMemoryFromChats: true,
        includeSensitiveTopicsInMemory: true,
      },
    });
    return {
      generateMemoryFromChats: user.generateMemoryFromChats,
      includeSensitiveTopicsInMemory: user.includeSensitiveTopicsInMemory,
    };
  }

  async toProfile(user: AuthUser, hasAvatar = false) {
    const activeMembership = getActiveMembership(user);
    const [mfa, account] = await Promise.all([
      this.prisma.userMfa.findUnique({
        where: { userId: user.id },
        select: { totpConfirmedAt: true },
      }),
      this.prisma.user.findUnique({
        where: { id: user.id },
        select: { hasChosenPassword: true, googleSub: true },
      }),
    ]);
    const hasChosenPassword = account?.hasChosenPassword ?? true;
    const mfaReauthentication = hasChosenPassword
      ? ('password' as const)
      : account?.googleSub
        ? ('google' as const)
        : ('unavailable' as const);
    const passwordSetupAvailable = Boolean(account?.googleSub);

    return {
      id: user.id,
      email: user.email,
      name: user.name,
      emailVerifiedAt: user.emailVerifiedAt,
      activeOrganizationId: user.activeOrganizationId,
      activeClientId: activeMembership?.activeClientId ?? null,
      role: activeMembership?.role ?? null,
      memberships: user.memberships,
      hasAvatar,
      authenticatorConfirmed: mfa?.totpConfirmedAt != null,
      hasChosenPassword,
      mfaReauthentication,
      passwordSetupAvailable,
      // Surfaced so the client can display a persistent impersonation notice.
      isImpersonated: user.impersonation !== undefined,
    };
  }
}
