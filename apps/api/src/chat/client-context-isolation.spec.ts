/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { NotFoundException } from '@nestjs/common';
import { AiProvider, MemoryScope, PlanTier } from '@contexual/database';
import { ClientBrandService } from '../clients/client-brand.service';
import { MemoriesService } from '../memories/memories.service';
import { ChatService } from './chat.service';

const NOVA = 'nova';
const GREEN = 'green';

async function collect<T>(stream: AsyncGenerator<T>): Promise<T[]> {
  const events: T[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function context(clientId: string | null) {
  return {
    organizationId: 'org-1',
    clientId,
    status: clientId ? 'ACTIVE' : null,
    canContribute: true,
    canManage: false,
  };
}

describe('client workspace context isolation', () => {
  const prompts: string[] = [];
  const membership = {
    id: 'membership-1',
    suspended: false,
    spendLimitCents: null,
    spendUsedCents: 0,
    tokenLimit: null,
    tokensUsed: 0,
    spendPeriodStartedAt: new Date(),
  };
  const organization = {
    id: 'org-1',
    planTier: PlanTier.FREE,
    monthlySpendLimitCents: null,
    monthlySpendUsedCents: 0,
    monthlyTokenLimit: null,
    monthlyTokensUsed: 0,
    usagePeriodStartedAt: new Date(),
  };
  const prisma = {
    membership: {
      findUnique: jest.fn().mockResolvedValue(membership),
      updateMany: jest.fn(),
    },
    organization: { findUnique: jest.fn().mockResolvedValue(organization) },
    conversation: {
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
      update: jest.fn(),
    },
    message: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
    },
    chatFolder: {
      findFirst: jest.fn().mockResolvedValue(null),
      delete: jest.fn().mockResolvedValue({ id: 'folder' }),
    },
    $transaction: jest.fn(),
    withTenant: jest.fn(
      (_organizationId: string, operation: (tx: unknown) => unknown) =>
        operation({
          conversation: {
            findUnique: jest.fn().mockResolvedValue({
              id: 'nova-chat',
              title: 'Nova thread',
              organizationId: 'org-1',
              userId: 'user-1',
              clientId: NOVA,
              messages: [
                {
                  id: 'm1',
                  parentId: null,
                  role: 'USER',
                  content: 'Nova private brief',
                  createdAt: new Date(),
                  metadata: null,
                  attachments: [],
                },
              ],
            }),
          },
        }),
    ),
  };
  const clients = {
    captureForUser: jest.fn(),
    assertWritable: jest.fn(),
    requireClient: jest.fn(),
  };
  const brand = {
    blockFor: jest.fn((_organizationId: string, clientId: string | null) => {
      if (clientId === NOVA) return 'Display name: Nova Digital';
      if (clientId === GREEN) return 'Display name: GreenLeaf';
      return '';
    }),
  };
  const memories = {
    getPromptMemories: jest.fn(
      (_organizationId: string, _userId: string, clientId: string | null) => {
        if (clientId === NOVA) {
          return [
            { title: 'Nova', content: 'nova-only-fact', scope: 'CLIENT' },
          ];
        }
        if (clientId === GREEN) {
          return [
            { title: 'Green', content: 'green-only-fact', scope: 'CLIENT' },
          ];
        }
        return [];
      },
    ),
    getPreferences: jest.fn().mockResolvedValue({
      generateMemoryFromChats: false,
      includeSensitiveTopicsInMemory: false,
    }),
  };
  const files = { getAttachments: jest.fn().mockResolvedValue([]) };
  const reservations = {
    reserve: jest.fn().mockResolvedValue({ id: 'reservation-1' }),
    release: jest.fn().mockResolvedValue({ count: 1 }),
    settle: jest.fn(),
  };
  const aiProvider = {
    streamChatCompletion: jest.fn(function* (
      _provider: unknown,
      _apiKey: unknown,
      _model: unknown,
      messages: { content: string }[],
    ) {
      prompts.push(messages.map((message) => message.content).join('\n'));
      yield* [] as { content: string }[];
      throw new Error('stop-after-prompt');
    }),
  };
  const service = new ChatService(
    prisma as never,
    {
      resolveChatCredentials: jest.fn().mockResolvedValue({
        provider: AiProvider.OPENAI,
        apiKey: 'test-key',
        model: 'gpt-5.6-luna',
        baseUrl: null,
      }),
    } as never,
    aiProvider as never,
    { record: jest.fn() } as never,
    memories as never,
    files as never,
    reservations as never,
    {
      collectContext: jest.fn().mockResolvedValue({
        context: '',
        events: [],
        webSearchActive: false,
        hadResults: false,
      }),
    } as never,
    clients as never,
    brand as never,
    {
      requestedModel: jest.fn(() => 'gpt-5.6-luna'),
      assertAllowed: jest.fn(),
    } as never,
  );

  beforeEach(() => {
    prompts.length = 0;
    jest.clearAllMocks();
    prisma.membership.findUnique.mockResolvedValue(membership);
    prisma.organization.findUnique.mockResolvedValue(organization);
    prisma.message.findMany.mockResolvedValue([]);
    prisma.conversation.findMany.mockResolvedValue([]);
    prisma.conversation.findFirst.mockReset();
    prisma.conversation.findUnique.mockReset();
    prisma.conversation.update.mockReset();
    prisma.message.findUnique.mockReset();
    prisma.message.findFirst.mockReset();
    prisma.chatFolder.findFirst.mockReset();
    prisma.chatFolder.delete.mockClear();
    prisma.$transaction.mockReset();
    prisma.conversation.create.mockImplementation(
      ({
        data,
      }: {
        data: { clientId: string | null; title: string; folderId?: string };
      }) => ({
        id: `conversation-${data.clientId ?? 'personal'}`,
        title: data.title,
        instructions: null,
        activeLeafId: null,
        webSearchEnabled: false,
        mcpServerIds: [],
        folderId: data.folderId ?? null,
      }),
    );
    files.getAttachments.mockResolvedValue([]);
    reservations.reserve.mockResolvedValue({ id: 'reservation-1' });
    clients.captureForUser.mockResolvedValue(context(null));
  });

  async function send(
    clientId: string | null,
    content: string,
    extra?: { conversationId?: string; folderId?: string },
  ) {
    clients.captureForUser.mockResolvedValue(context(clientId));
    await expect(
      collect(
        service.streamMessage('org-1', 'user-1', {
          content,
          ...extra,
        }),
      ),
    ).rejects.toThrow('stop-after-prompt');
    return prompts.at(-1) ?? '';
  }

  it('injects only the active client brand, memory, and folder into a new chat', async () => {
    prisma.chatFolder.findFirst.mockImplementation(
      ({ where }: { where: { id: string; clientId: string | null } }) => {
        if (where.id === 'folder-nova' && where.clientId === NOVA) {
          return {
            id: 'folder-nova',
            instructions: 'Nova folder voice',
            defaultModel: null,
            clientId: NOVA,
            files: [],
          };
        }
        return null;
      },
    );

    const novaPrompt = await send(NOVA, 'Write a launch post', {
      folderId: 'folder-nova',
    });

    expect(novaPrompt).toContain('Display name: Nova Digital');
    expect(novaPrompt).toContain('nova-only-fact');
    expect(novaPrompt).toContain('Nova folder voice');
    expect(novaPrompt).not.toContain('GreenLeaf');
    expect(novaPrompt).not.toContain('green-only-fact');
    expect(prisma.conversation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          clientId: NOVA,
          folderId: 'folder-nova',
        }),
      }),
    );
    expect(files.getAttachments).toHaveBeenCalledWith(
      'org-1',
      'user-1',
      [],
      NOVA,
    );
    expect(reservations.reserve).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: NOVA }),
    );
    expect(clients.captureForUser).toHaveBeenCalledTimes(1);
  });

  it('uses GreenLeaf context after the active client changes', async () => {
    const first = await send(NOVA, 'Write for Nova');
    const second = await send(GREEN, 'Write for GreenLeaf');

    expect(first).toContain('Display name: Nova Digital');
    expect(first).not.toContain('GreenLeaf');
    expect(second).toContain('Display name: GreenLeaf');
    expect(second).toContain('green-only-fact');
    expect(second).not.toContain('Nova Digital');
    expect(second).not.toContain('nova-only-fact');
    expect(brand.blockFor).toHaveBeenLastCalledWith('org-1', GREEN);
    expect(memories.getPromptMemories).toHaveBeenLastCalledWith(
      'org-1',
      'user-1',
      GREEN,
    );
  });

  it('does not continue another client conversation with the newly active brand', async () => {
    prisma.conversation.findUnique.mockResolvedValue({
      id: 'nova-chat',
      title: 'Nova thread',
      organizationId: 'org-1',
      userId: 'user-1',
      clientId: NOVA,
      isArchived: false,
      instructions: null,
      activeLeafId: null,
      webSearchEnabled: false,
      mcpServerIds: [],
      folderId: null,
    });
    clients.captureForUser.mockResolvedValue(context(GREEN));

    await expect(
      collect(
        service.streamMessage('org-1', 'user-1', {
          conversationId: 'nova-chat',
          content: 'Continue this',
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(aiProvider.streamChatCompletion).not.toHaveBeenCalled();
    expect(memories.getPromptMemories).not.toHaveBeenCalled();
    expect(prisma.conversation.create).not.toHaveBeenCalled();
  });

  it('keeps client brand and client memories out of the personal workspace', async () => {
    const prompt = await send(null, 'Write a personal note');

    expect(prompt).not.toContain('Nova Digital');
    expect(prompt).not.toContain('GreenLeaf');
    expect(prompt).not.toContain('nova-only-fact');
    expect(prompt).not.toContain('green-only-fact');
    expect(brand.blockFor).toHaveBeenCalledWith('org-1', null);
    expect(memories.getPromptMemories).toHaveBeenCalledWith(
      'org-1',
      'user-1',
      null,
    );
    expect(prisma.conversation.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ clientId: null, userId: 'user-1' }),
      }),
    );
  });

  it('lists conversations for the active client only', async () => {
    clients.captureForUser.mockResolvedValue(context(NOVA));
    await service.listConversations('org-1', 'user-1');
    expect(prisma.conversation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org-1',
          clientId: NOVA,
        }),
      }),
    );
    const novaWhere = prisma.conversation.findMany.mock.calls[0][0].where;
    expect(novaWhere.userId).toBeUndefined();

    clients.captureForUser.mockResolvedValue(context(null));
    await service.listConversations('org-1', 'user-1');
    expect(prisma.conversation.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          clientId: null,
          userId: 'user-1',
        }),
      }),
    );
  });

  it('rejects a project folder that belongs to the other client', async () => {
    prisma.chatFolder.findFirst.mockResolvedValue(null);
    clients.captureForUser.mockResolvedValue(context(NOVA));

    await expect(
      collect(
        service.streamMessage('org-1', 'user-1', {
          content: 'Use the other project',
          folderId: 'folder-green',
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(prisma.chatFolder.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'folder-green', clientId: NOVA }),
      }),
    );
    expect(aiProvider.streamChatCompletion).not.toHaveBeenCalled();
  });

  it('does not open another client conversation by id', async () => {
    clients.captureForUser.mockResolvedValue(context(GREEN));

    await expect(
      service.getConversation('org-1', 'user-1', 'nova-chat'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('opens a conversation that belongs to the active client', async () => {
    clients.captureForUser.mockResolvedValue(context(NOVA));

    const opened = await service.getConversation(
      'org-1',
      'user-1',
      'nova-chat',
    );

    expect(opened.messages.map((message) => message.content)).toContain(
      'Nova private brief',
    );
  });

  it('rejects editing, regenerating, sharing, and archiving another client conversation', async () => {
    clients.captureForUser.mockResolvedValue(context(GREEN));
    prisma.message.findUnique.mockResolvedValue({
      id: 'msg-1',
      role: 'USER',
      parentId: null,
      conversationId: 'nova-chat',
      conversation: {
        id: 'nova-chat',
        title: 'Nova thread',
        model: 'gpt-5.6-luna',
        organizationId: 'org-1',
        userId: 'user-1',
        clientId: NOVA,
      },
    });
    prisma.conversation.findFirst.mockImplementation(
      ({ where }: { where: { clientId?: string | null } }) => {
        if (where.clientId && where.clientId !== NOVA) return null;
        return {
          id: 'nova-chat',
          title: 'Nova thread',
          model: 'gpt-5.6-luna',
          provider: 'OPENAI',
          userId: 'user-1',
          clientId: NOVA,
          shareToken: null,
          isShared: false,
        };
      },
    );
    prisma.conversation.findUnique.mockResolvedValue({
      organizationId: 'org-1',
      userId: 'user-1',
      clientId: NOVA,
    });

    await expect(
      collect(
        service.streamEditMessage(
          'org-1',
          'user-1',
          'msg-1',
          'Edited',
          undefined,
        ),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      collect(
        service.streamRegenerate('org-1', 'user-1', {
          conversationId: 'nova-chat',
          assistantMessageId: 'assistant-1',
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.shareConversation('org-1', 'user-1', 'nova-chat'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.archiveConversation('org-1', 'user-1', 'nova-chat'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.conversation.update).not.toHaveBeenCalled();
  });

  it('archives and shares a conversation in the active client', async () => {
    clients.captureForUser.mockResolvedValue(context(NOVA));
    prisma.conversation.findUnique.mockResolvedValue({
      organizationId: 'org-1',
      userId: 'user-1',
      clientId: NOVA,
    });
    prisma.conversation.findFirst.mockImplementation(
      ({ where }: { where: { clientId?: string | null } }) =>
        where.clientId === NOVA
          ? { id: 'nova-chat', shareToken: null, isShared: false }
          : null,
    );
    prisma.conversation.update.mockImplementation(
      ({ data }: { data: Record<string, unknown> }) => ({
        id: 'nova-chat',
        shareToken: data.shareToken ?? null,
        isShared: data.isShared ?? false,
        shareExpiresAt: data.shareExpiresAt ?? null,
      }),
    );
    prisma.organization.findUnique.mockResolvedValue({
      ...organization,
      publicSharingPolicy: 'ENABLED',
      publicShareMaxExpiry: 'UNLIMITED',
    });

    await expect(
      service.archiveConversation('org-1', 'user-1', 'nova-chat'),
    ).resolves.toEqual({ ok: true });
    await expect(
      service.shareConversation('org-1', 'user-1', 'nova-chat'),
    ).resolves.toMatchObject({ id: 'nova-chat', isShared: true });
  });

  it('rejects deleting or attaching a folder from another client', async () => {
    prisma.chatFolder.findFirst.mockImplementation(
      ({ where }: { where: { id: string; clientId: string | null } }) =>
        where.id === 'folder-nova' && where.clientId === NOVA
          ? { id: 'folder-nova' }
          : null,
    );
    prisma.conversation.findFirst.mockImplementation(
      ({ where }: { where: { clientId?: string | null } }) =>
        where.clientId === NOVA ? { id: 'nova-chat' } : null,
    );
    prisma.conversation.update.mockResolvedValue({
      id: 'nova-chat',
      title: 'Nova thread',
      updatedAt: new Date(),
      folderId: 'folder-nova',
      pinnedAt: null,
      instructions: null,
      webSearchEnabled: false,
      mcpServerIds: [],
    });

    clients.captureForUser.mockResolvedValue(context(GREEN));
    await expect(
      service.deleteFolder('org-1', 'user-1', 'folder-nova'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.updateConversation('org-1', 'user-1', 'nova-chat', {
        folderId: 'folder-nova',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.chatFolder.delete).not.toHaveBeenCalled();
    expect(prisma.conversation.update).not.toHaveBeenCalled();

    clients.captureForUser.mockResolvedValue(context(NOVA));
    await expect(
      service.deleteFolder('org-1', 'user-1', 'folder-nova'),
    ).resolves.toEqual({ ok: true });
    await expect(
      service.updateConversation('org-1', 'user-1', 'nova-chat', {
        folderId: 'folder-nova',
      }),
    ).resolves.toMatchObject({ id: 'nova-chat' });
    expect(prisma.chatFolder.delete).toHaveBeenCalledWith({
      where: { id: 'folder-nova' },
    });
  });
});

describe('brand and memory lookups', () => {
  it('loads the brand kit for the requested client and nothing for the personal workspace', async () => {
    const lookups: Array<string | null> = [];
    const prisma = {
      withTenant: jest.fn(
        (_organizationId: string, operation: (tx: unknown) => unknown) =>
          operation({
            clientBrandKit: {
              findFirst: jest.fn(
                ({ where }: { where: { clientId: string } }) => {
                  lookups.push(where.clientId);
                  if (where.clientId === NOVA) {
                    return { displayName: 'Nova Digital', tone: 'bold' };
                  }
                  if (where.clientId === GREEN) {
                    return { displayName: 'GreenLeaf', tone: 'calm' };
                  }
                  return null;
                },
              ),
            },
          }),
      ),
    };
    const brand = new ClientBrandService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const nova = await brand.blockFor('org-1', NOVA);
    const green = await brand.blockFor('org-1', GREEN);
    const personal = await brand.blockFor('org-1', null);

    expect(nova).toContain('Nova Digital');
    expect(nova).not.toContain('GreenLeaf');
    expect(green).toContain('GreenLeaf');
    expect(green).not.toContain('Nova Digital');
    expect(personal).toBe('');
    expect(lookups).toEqual([NOVA, GREEN]);
  });

  it('does not read another client memory, and skips client memories for the personal workspace', async () => {
    const queries: Array<Record<string, unknown>> = [];
    const prisma = {
      withTenant: jest.fn(
        (_organizationId: string, operation: (tx: unknown) => unknown) =>
          operation({
            memory: {
              findMany: jest.fn(
                ({ where }: { where: Record<string, unknown> }) => {
                  queries.push(where);
                  if (where.clientId === NOVA) {
                    return [
                      {
                        title: 'Nova',
                        content: 'nova-only-fact',
                        scope: MemoryScope.CLIENT,
                      },
                    ];
                  }
                  if (where.clientId === GREEN) {
                    return [
                      {
                        title: 'Green',
                        content: 'green-only-fact',
                        scope: MemoryScope.CLIENT,
                      },
                    ];
                  }
                  if (where.scope === MemoryScope.USER) {
                    return [
                      {
                        title: 'Personal',
                        content: 'personal-fact',
                        scope: MemoryScope.USER,
                      },
                    ];
                  }
                  return [];
                },
              ),
            },
          }),
      ),
    };
    const memories = new MemoriesService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const nova = await memories.getPromptMemories('org-1', 'user-1', NOVA);
    const personal = await memories.getPromptMemories('org-1', 'user-1', null);

    expect(nova.map((row) => row.content)).toContain('nova-only-fact');
    expect(nova.map((row) => row.content)).not.toContain('green-only-fact');
    expect(nova.map((row) => row.content)).not.toContain('personal-fact');
    expect(personal.map((row) => row.content)).not.toContain('nova-only-fact');
    expect(queries.some((where) => where.clientId === GREEN)).toBe(false);
    expect(
      queries
        .filter((where) => where.clientId === NOVA)
        .every((where) => where.scope !== MemoryScope.USER),
    ).toBe(true);
    expect(
      queries.some(
        (where) => where.scope === MemoryScope.USER && where.clientId === null,
      ),
    ).toBe(true);
    expect(
      queries.some(
        (where) =>
          where.scope === MemoryScope.CLIENT && where.clientId === null,
      ),
    ).toBe(false);
  });
});
