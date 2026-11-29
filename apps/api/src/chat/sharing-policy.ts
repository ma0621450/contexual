import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type {
  PublicShareMaxExpiry,
  PublicSharingPolicy,
} from '@contexual/database';

export type ShareExpiryChoice = '1h' | '24h' | '7d' | 'never';

const CHOICE_MS: Record<ShareExpiryChoice, number> = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  never: Number.POSITIVE_INFINITY,
};

const MAX_MS: Record<PublicShareMaxExpiry, number> = {
  HOUR: CHOICE_MS['1h'],
  DAY: CHOICE_MS['24h'],
  WEEK: CHOICE_MS['7d'],
  UNLIMITED: Number.POSITIVE_INFINITY,
};

const MAX_LABEL: Record<PublicShareMaxExpiry, string> = {
  HOUR: '1 hour',
  DAY: '24 hours',
  WEEK: '7 days',
  UNLIMITED: 'no limit',
};

export type SharingPolicyRecord = {
  publicSharingPolicy: PublicSharingPolicy;
  publicShareMaxExpiry: PublicShareMaxExpiry;
};

export function assertCanShare(policy: PublicSharingPolicy): void {
  if (policy === 'DISABLED') {
    throw new ForbiddenException('Sharing is disabled for this organization');
  }
}

export function publicLinksOpen(policy: PublicSharingPolicy): boolean {
  return policy === 'ENABLED';
}

export function organizationLinksOpen(policy: PublicSharingPolicy): boolean {
  return policy === 'ENABLED' || policy === 'ORGANIZATION_ONLY';
}

export function shareVisibility(
  policy: PublicSharingPolicy,
): 'public' | 'organization' {
  return policy === 'ENABLED' ? 'public' : 'organization';
}

export function assertShareExpiryAllowed(
  choice: ShareExpiryChoice | undefined,
  max: PublicShareMaxExpiry,
): void {
  const requested = CHOICE_MS[choice ?? 'never'];
  if (requested > MAX_MS[max]) {
    throw new BadRequestException(
      `Share links in this organization cannot last longer than ${MAX_LABEL[max]}`,
    );
  }
}

type PublicAttachment = {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
};

type PublicMessage = {
  attachments?: PublicAttachment[];
};

/**
 * Anonymous viewers get the conversation text without the share secret,
 * private instructions, file ids, or file sizes.
 */
export function toPublicConversationView<
  T extends {
    instructions?: unknown;
    shareToken?: unknown;
    shareExpiresAt?: unknown;
    messages: Array<PublicMessage & Record<string, unknown>>;
  },
>(detail: T) {
  const rest = { ...detail };
  delete rest.instructions;
  delete rest.shareToken;
  delete rest.shareExpiresAt;
  const { messages } = detail;

  return {
    ...rest,
    messages: messages.map((message, messageIndex) => ({
      ...message,
      attachments: (message.attachments ?? []).map((file, fileIndex) => ({
        id: `public-${messageIndex}-${fileIndex}`,
        filename: file.filename,
        mimeType: file.mimeType,
        sizeBytes: 0,
      })),
    })),
  };
}
