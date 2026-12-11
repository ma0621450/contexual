import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { ChatService } from './chat.service';

type Policy = 'ENABLED' | 'ORGANIZATION_ONLY' | 'DISABLED';
type MaxExpiry = 'HOUR' | 'DAY' | 'WEEK' | 'UNLIMITED';

type StoredConversation = {
  id: string;
  organizationId: string;
  userId: string;
  clientId: string | null;
  title: string;
  model: string;
  provider: string;
  folderId: string | null;
  pinnedAt: Date | null;
  instructions: string | null;
  shareToken: string | null;
  isShared: boolean;
  shareExpiresAt: Date | null;
  activeLeafId: string | null;
  webSearchEnabled: boolean;
  isArchived: boolean;
  messages: Array<{
    id: string;
    parentId: string | null;
    role: string;
    content: string;
    createdAt: Date;
    metadata: null;
    attachments: Array<{
      file: {
        id: string;
        filename: string;
        mimeType: string;
        sizeBytes: number;
      };
    }>;
  }>;
};

function matches(
  conversation: StoredConversation,
  where: Record<string, unknown>,
): boolean {
  if (where.id && conversation.id !== where.id) return false;
  if (
    where.organizationId &&
    conversation.organizationId !== where.organizationId
  ) {
    return false;
  }
  if (where.userId && conversation.userId !== where.userId) return false;
  if (
    Object.prototype.hasOwnProperty.call(where, 'clientId') &&
    (conversation.clientId ?? null) !== (where.clientId ?? null)
  ) {
    return false;
  }
  if (where.shareToken && conversation.shareToken !== where.shareToken)
    return false;
  if (
    where.isShared !== undefined &&
    conversation.isShared !== where.isShared
  ) {
    return false;
  }
  if (
    where.isArchived !== undefined &&
    conversation.isArchived !== where.isArchived
  ) {
    return false;
  }
  const clauses = where.OR as Array<Record<string, unknown>> | undefined;
  if (clauses) {
    const open = clauses.some((clause) => {
      if (clause.shareExpiresAt === null)
        return conversation.shareExpiresAt === null;
      const comparison = clause.shareExpiresAt;
      return Boolean(
        comparison?.gt &&
        conversation.shareExpiresAt &&
        conversation.shareExpiresAt > comparison.gt,
      );
    });
    if (!open) return false;
  }
  return true;
}

function createHarness(options?: { policy?: Policy; maxExpiry?: MaxExpiry }) {
  const audits: Array<Record<string, unknown>> = [];
  const organization = {
    id: 'org-1',
    publicSharingPolicy: options?.policy ?? 'ENABLED',
    publicShareMaxExpiry: options?.maxExpiry ?? 'UNLIMITED',
  };
  const conversation: StoredConversation = {
    id: 'conv-1',
    organizationId: 'org-1',
    userId: 'owner-1',
    clientId: null,
    title: 'Launch',
    model: 'gpt',
    provider: 'OPENAI',
    folderId: null,
    pinnedAt: null,
    instructions: 'keep private',
    shareToken: null,
    isShared: false,
    shareExpiresAt: null,
    activeLeafId: null,
    webSearchEnabled: false,
    isArchived: false,
    messages: [
      {
        id: 'msg-1',
        parentId: null,
        role: 'USER',
        content: 'hello',
        createdAt: new Date('2026-01-01T00:00:00Z'),
        metadata: null,
        attachments: [
          {
            file: {
              id: 'file-real',
              filename: 'brief.pdf',
              mimeType: 'application/pdf',
              sizeBytes: 4096,
            },
          },
        ],
      },
    ],
  };

  const prisma = {
    organization: {
      findUnique: jest.fn(() => organization),
    },
    conversation: {
      findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) => {
        if (!matches(conversation, where)) return null;
        return { ...conversation };
      }),
      findUnique: jest.fn(({ where }: { where: { id: string } }) =>
        conversation.id === where.id ? { ...conversation } : null,
      ),
      update: jest.fn(({ data }: { data: Partial<StoredConversation> }) => {
        Object.assign(conversation, data);
        return { ...conversation };
      }),
    },
    withTenant: jest.fn(
      (_organizationId: string, callback: (tx: unknown) => Promise<unknown>) =>
        callback(prisma),
    ),
  };

  const auditService = {
    record: jest.fn((entry: Record<string, unknown>) => {
      audits.push(entry);
    }),
  };

  const service = new ChatService(
    prisma as never,
    {} as never,
    {} as never,
    auditService as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {
      captureForUser: jest.fn(() => ({
        organizationId: 'org-1',
        clientId: null,
        status: null,
        canContribute: true,
        canManage: false,
      })),
      assertWritable: jest.fn(),
    } as never,
    {} as never,
    {} as never,
  );

  return { service, conversation, organization, audits, auditService };
}

describe('ChatService sharing policies', () => {
  it('creates a public link when sharing is enabled', async () => {
    const { service, conversation, audits } = createHarness();
    const shared = await service.shareConversation(
      'org-1',
      'owner-1',
      'conv-1',
      '24h',
    );

    expect(shared.visibility).toBe('public');
    expect(shared.shareToken).toHaveLength(36);
    expect(conversation.isShared).toBe(true);
    expect(audits[0]).toMatchObject({
      action: 'conversation.shared',
      actorId: 'owner-1',
    });
    expect(JSON.stringify(audits)).not.toContain(shared.shareToken);

    const publicView = await service.getPublicConversation(shared.shareToken);
    expect(publicView).not.toHaveProperty('shareToken');
    expect(publicView).not.toHaveProperty('instructions');
    expect(JSON.stringify(publicView)).not.toContain('file-real');
    expect(JSON.stringify(publicView)).not.toContain('keep private');

    const memberView = await service.getSharedConversation(
      'org-1',
      shared.shareToken,
    );
    expect(memberView.instructions).toBe('keep private');
  });

  it('keeps an organization link off the public endpoint', async () => {
    const { service } = createHarness({ policy: 'ORGANIZATION_ONLY' });
    const shared = await service.shareConversation(
      'org-1',
      'owner-1',
      'conv-1',
    );

    expect(shared.visibility).toBe('organization');
    await expect(
      service.getPublicConversation(shared.shareToken),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.getSharedConversation('org-1', shared.shareToken),
    ).resolves.toMatchObject({ id: 'conv-1' });
  });

  it('blocks new shares and existing links when sharing is disabled', async () => {
    const enabled = createHarness();
    const shared = await enabled.service.shareConversation(
      'org-1',
      'owner-1',
      'conv-1',
    );
    enabled.organization.publicSharingPolicy = 'DISABLED';

    await expect(
      enabled.service.getPublicConversation(shared.shareToken),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      enabled.service.getSharedConversation('org-1', shared.shareToken),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      enabled.service.shareConversation('org-1', 'owner-1', 'conv-1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('hides expired links and regenerates the token after revocation', async () => {
    const { service, conversation, audits } = createHarness();
    const first = await service.shareConversation(
      'org-1',
      'owner-1',
      'conv-1',
      '1h',
    );
    conversation.shareExpiresAt = new Date(Date.now() - 60_000);

    await expect(
      service.getPublicConversation(first.shareToken),
    ).rejects.toBeInstanceOf(NotFoundException);

    await service.unshareConversation('org-1', 'owner-1', 'conv-1');
    expect(conversation.shareToken).toBeNull();
    expect(conversation.isShared).toBe(false);
    expect(audits.map((entry) => entry.action)).toContain(
      'conversation.unshared',
    );

    const second = await service.shareConversation(
      'org-1',
      'owner-1',
      'conv-1',
      '1h',
    );
    expect(second.shareToken).not.toBe(first.shareToken);
  });

  it('does not let another organization open the link', async () => {
    const { service } = createHarness();
    const shared = await service.shareConversation(
      'org-1',
      'owner-1',
      'conv-1',
    );

    await expect(
      service.getSharedConversation('org-2', shared.shareToken),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects a lifetime longer than the organization maximum', async () => {
    const { service } = createHarness({ maxExpiry: 'DAY' });
    await expect(
      service.shareConversation('org-1', 'owner-1', 'conv-1', '7d'),
    ).rejects.toThrow(/cannot last longer than 24 hours/);
  });

  it('keeps the same token when an active share is updated', async () => {
    const { service } = createHarness();
    const first = await service.shareConversation(
      'org-1',
      'owner-1',
      'conv-1',
      '1h',
    );
    const second = await service.shareConversation(
      'org-1',
      'owner-1',
      'conv-1',
      '24h',
    );
    expect(second.shareToken).toBe(first.shareToken);
  });
});
