import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  assertCanShare,
  assertShareExpiryAllowed,
  organizationLinksOpen,
  publicLinksOpen,
  shareVisibility,
  toPublicConversationView,
} from './sharing-policy';

describe('sharing policy', () => {
  it('allows public links only when the organization policy is enabled', () => {
    expect(publicLinksOpen('ENABLED')).toBe(true);
    expect(publicLinksOpen('ORGANIZATION_ONLY')).toBe(false);
    expect(publicLinksOpen('DISABLED')).toBe(false);
    expect(organizationLinksOpen('ENABLED')).toBe(true);
    expect(organizationLinksOpen('ORGANIZATION_ONLY')).toBe(true);
    expect(organizationLinksOpen('DISABLED')).toBe(false);
    expect(shareVisibility('ENABLED')).toBe('public');
    expect(shareVisibility('ORGANIZATION_ONLY')).toBe('organization');
  });

  it('rejects new shares when sharing is disabled', () => {
    expect(() => assertCanShare('DISABLED')).toThrow(ForbiddenException);
    expect(() => assertCanShare('ENABLED')).not.toThrow();
    expect(() => assertCanShare('ORGANIZATION_ONLY')).not.toThrow();
  });

  it('rejects an expiry longer than the organization maximum', () => {
    expect(() => assertShareExpiryAllowed('7d', 'DAY')).toThrow(
      BadRequestException,
    );
    expect(() => assertShareExpiryAllowed('never', 'WEEK')).toThrow(
      BadRequestException,
    );
    expect(() => assertShareExpiryAllowed('24h', 'DAY')).not.toThrow();
    expect(() => assertShareExpiryAllowed('1h', 'HOUR')).not.toThrow();
    expect(() => assertShareExpiryAllowed(undefined, 'HOUR')).toThrow(
      BadRequestException,
    );
    expect(() =>
      assertShareExpiryAllowed(undefined, 'UNLIMITED'),
    ).not.toThrow();
  });

  it('strips secrets and file identifiers from a public conversation', () => {
    const view = toPublicConversationView({
      id: 'conv',
      title: 'Plan',
      instructions: 'internal only',
      shareToken: 'secret-token',
      shareExpiresAt: new Date(),
      messages: [
        {
          id: 'msg',
          content: 'hello',
          attachments: [
            {
              id: 'file-real',
              filename: 'brief.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 4096,
            },
          ],
        },
      ],
    });

    expect(view).not.toHaveProperty('instructions');
    expect(view).not.toHaveProperty('shareToken');
    expect(view).not.toHaveProperty('shareExpiresAt');
    expect(JSON.stringify(view)).not.toContain('file-real');
    expect(JSON.stringify(view)).not.toContain('secret-token');
    expect(JSON.stringify(view)).not.toContain('internal only');
    expect(view.messages[0]?.attachments?.[0]).toEqual({
      id: 'public-0-0',
      filename: 'brief.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 0,
    });
  });
});
