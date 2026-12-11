import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EncryptionService } from '../common/crypto/encryption.service';
import { PrismaService } from '../database/prisma.service';
import { sealEmailContent } from './email-content';

type SendMailParams = {
  to: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
};

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
  ) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('RESEND_API_KEY') &&
      this.config.get<string>('EMAIL_FROM'),
    );
  }

  async sendVerificationOtp(
    to: string,
    name: string,
    otp: string,
    idempotencyKey: string,
  ): Promise<void> {
    await this.send({
      to,
      idempotencyKey,
      subject: 'Verify your Promplex email',
      text: `Hi ${name},\n\nYour verification code is ${otp}. It expires in 15 minutes.\n`,
      html: `<p>Hi ${this.escapeHtml(name)},</p><p>Your verification code is <strong>${otp}</strong>.</p><p>It expires in 15 minutes.</p>`,
    });
  }

  async sendTeamInvite(params: {
    to: string;
    organizationName: string;
    inviterName: string;
    inviteUrl: string;
    idempotencyKey: string;
  }): Promise<void> {
    await this.send({
      to: params.to,
      idempotencyKey: params.idempotencyKey,
      subject: `Join ${params.organizationName} on Promplex`,
      text: `${params.inviterName} invited you to join ${params.organizationName} on Promplex.\n\nAccept the invite: ${params.inviteUrl}\n`,
      html: `<p>${this.escapeHtml(params.inviterName)} invited you to join <strong>${this.escapeHtml(params.organizationName)}</strong> on Promplex.</p><p><a href="${params.inviteUrl}">Accept invitation</a></p>`,
    });
  }

  async sendPasswordReset(params: {
    to: string;
    name: string;
    resetUrl: string;
    idempotencyKey: string;
  }): Promise<void> {
    await this.send({
      to: params.to,
      idempotencyKey: params.idempotencyKey,
      subject: 'Reset your Promplex password',
      text: `Hi ${params.name},\n\nReset your password: ${params.resetUrl}\n\nThis link expires in 1 hour.\n`,
      html: `<p>Hi ${this.escapeHtml(params.name)},</p><p><a href="${params.resetUrl}">Reset your password</a></p><p>This link expires in 1 hour.</p>`,
    });
  }

  async sendMfaResetNotice(params: {
    to: string;
    name: string;
    organizationNames: string[];
    actorName: string;
    idempotencyKey: string;
  }): Promise<void> {
    const names = params.organizationNames.join(', ');
    await this.send({
      to: params.to,
      idempotencyKey: params.idempotencyKey,
      subject: 'Your Promplex authenticator was reset',
      text: `Hi ${params.name},\n\n${params.actorName} reset two-step verification for your entire Promplex account, not only one workspace. This covers ${names}. Your other sessions were signed out. Sign in again and set up an authenticator if you are asked for a code.\n\nIf you did not expect this, contact an admin of each workspace you belong to.\n`,
      html: `<p>Hi ${this.escapeHtml(params.name)},</p><p>${this.escapeHtml(params.actorName)} reset two-step verification for your <strong>entire Promplex account</strong>, not only one workspace. This covers ${this.escapeHtml(names)}. Your other sessions were signed out.</p><p>If you did not expect this, contact an admin of each workspace you belong to.</p>`,
    });
  }

  async sendDomainJoinRequested(params: {
    to: string;
    organizationName: string;
    requesterName: string;
    requesterEmail: string;
    reviewUrl: string;
    idempotencyKey: string;
  }): Promise<void> {
    await this.send({
      to: params.to,
      idempotencyKey: params.idempotencyKey,
      subject: `New workspace request for ${params.organizationName}`,
      text: `${params.requesterName} (${params.requesterEmail}) requested access to ${params.organizationName}.\n\nReview the request: ${params.reviewUrl}\n`,
      html: `<p>${this.escapeHtml(params.requesterName)} (${this.escapeHtml(params.requesterEmail)}) requested access to <strong>${this.escapeHtml(params.organizationName)}</strong>.</p><p><a href="${params.reviewUrl}">Review the request</a></p>`,
    });
  }

  async sendDomainJoinApproved(params: {
    to: string;
    name: string;
    organizationName: string;
    dashboardUrl: string;
    activeOrgChanged: boolean;
    idempotencyKey: string;
  }): Promise<void> {
    const switchCopy = params.activeOrgChanged
      ? `Open ${params.organizationName}: ${params.dashboardUrl}`
      : `Your current workspace was left unchanged. You can switch to ${params.organizationName}: ${params.dashboardUrl}`;
    await this.send({
      to: params.to,
      idempotencyKey: params.idempotencyKey,
      subject: `You joined ${params.organizationName} on Promplex`,
      text: `Hi ${params.name},\n\nAn admin approved your request to join ${params.organizationName}.\n\n${switchCopy}\n`,
      html: `<p>Hi ${this.escapeHtml(params.name)},</p><p>An admin approved your request to join <strong>${this.escapeHtml(params.organizationName)}</strong>.</p><p>${this.escapeHtml(switchCopy)}</p>`,
    });
  }

  async sendDomainJoinRejected(params: {
    to: string;
    name: string;
    organizationName: string;
    note: string | null;
    idempotencyKey: string;
  }): Promise<void> {
    const noteText = params.note ? `\n\nNote: ${params.note}\n` : '\n';
    const noteHtml = params.note
      ? `<p>Note: ${this.escapeHtml(params.note)}</p>`
      : '';
    await this.send({
      to: params.to,
      idempotencyKey: params.idempotencyKey,
      subject: `Your request to join ${params.organizationName} was declined`,
      text: `Hi ${params.name},\n\nAn admin declined your request to join ${params.organizationName}.${noteText}`,
      html: `<p>Hi ${this.escapeHtml(params.name)},</p><p>An admin declined your request to join <strong>${this.escapeHtml(params.organizationName)}</strong>.</p>${noteHtml}`,
    });
  }

  async sendClientBudgetWarning(params: {
    to: string;
    name: string;
    clientName: string;
    threshold: number;
    idempotencyKey: string;
  }): Promise<void> {
    await this.send({
      to: params.to,
      idempotencyKey: params.idempotencyKey,
      subject: `${params.clientName} reached ${params.threshold}% of its budget`,
      text: `Hi ${params.name},\n\n${params.clientName} has reached ${params.threshold}% of its monthly client budget. Figures are catalog estimates in USD, not invoices.\n`,
      html: `<p>Hi ${this.escapeHtml(params.name)},</p><p><strong>${this.escapeHtml(params.clientName)}</strong> has reached ${params.threshold}% of its monthly client budget.</p><p>Figures are catalog estimates in USD, not invoices.</p>`,
    });
  }

  async sendMfaDisabledNotice(params: {
    to: string;
    name: string;
    idempotencyKey: string;
  }): Promise<void> {
    await this.send({
      to: params.to,
      idempotencyKey: params.idempotencyKey,
      subject: 'Two-step verification was turned off',
      text: `Hi ${params.name},\n\nTwo-step verification was turned off on your Promplex account and your sessions were signed out. If you did not do this, reset your password and contact your organization admin.\n`,
      html: `<p>Hi ${this.escapeHtml(params.name)},</p><p>Two-step verification was turned off on your Promplex account and your sessions were signed out.</p><p>If you did not do this, reset your password and contact your organization admin.</p>`,
    });
  }

  private async send(params: SendMailParams): Promise<void> {
    if (!this.isConfigured()) {
      if (this.config.get<string>('NODE_ENV') === 'production') {
        throw new Error('Email delivery is not configured');
      }
      this.logger.log(`[dev email] To: ${params.to}; ${params.subject}`);
      return;
    }

    await this.prisma.emailOutbox.upsert({
      where: { idempotencyKey: params.idempotencyKey },
      update: {},
      create: {
        idempotencyKey: params.idempotencyKey,
        to: params.to,
        subject: params.subject,
        html: sealEmailContent(this.encryption, params.html),
        text: sealEmailContent(this.encryption, params.text),
        maxAttempts: Number(this.config.get<string>('EMAIL_MAX_ATTEMPTS') || 5),
      },
    });
  }

  private escapeHtml(value: string): string {
    return value
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }
}
