import { Test, TestingModule } from '@nestjs/testing';
import { AiProvider, ConnectorProvider } from '@contexual/database';
import { ChatAgentService } from './chat-agent.service';
import { planAgentTools } from './chat-agent.plan';
import { WebSearchService } from './web-search.service';
import { FilesService } from '../files/files.service';
import { AiProviderClient } from './ai-provider.client';
import { ProvidersService } from '../providers/providers.service';
import { McpService } from '../mcp/mcp.service';
import { ConnectorsService } from '../connectors/connectors.service';
import { GoogleToolsExecutor } from './google-tools.executor';
import { GithubToolsExecutor } from './github-tools.executor';
import { ConnectorSupervisionService } from '../connector-supervision/connector-supervision.service';

describe('planAgentTools', () => {
  it('plans search, url read, and file search', () => {
    const tools = planAgentTools(
      'Summarize https://example.com pricing',
      true,
    );
    expect(tools.some((tool) => tool.name === 'web_search')).toBe(true);
    expect(
      tools.some(
        (tool) =>
          tool.name === 'read_url' && tool.url === 'https://example.com',
      ),
    ).toBe(true);
    expect(tools.some((tool) => tool.name === 'search_files')).toBe(true);
  });

  it('skips web search when disabled', () => {
    const tools = planAgentTools('billing policy', false);
    expect(tools.some((tool) => tool.name === 'web_search')).toBe(false);
    expect(tools.some((tool) => tool.name === 'search_files')).toBe(true);
  });
});

describe('ChatAgentService', () => {
  let service: ChatAgentService;
  const webSearch = {
    search: jest.fn(),
    readUrl: jest.fn(),
  };
  const filesService = {
    searchWorkspaceFiles: jest.fn(),
  };
  const aiProvider = {
    completeWithTools: jest.fn(),
  };
  const providersService = {
    getDecryptedKey: jest.fn().mockResolvedValue(null),
  };
  const mcpService = {
    getAgentTools: jest.fn().mockResolvedValue({
      tools: [],
      bindings: new Map(),
      errors: [],
    }),
    executeBoundTool: jest.fn(),
  };
  const connectors = {
    listActiveGooglePlugins: jest.fn().mockResolvedValue([]),
    listActiveLivePlugins: jest.fn().mockResolvedValue([]),
    getGithubCapabilities: jest.fn().mockResolvedValue(null),
  };
  const googleTools = {
    execute: jest.fn(),
  };
  const githubTools = {
    execute: jest.fn(),
  };
  const supervision = {
    authorizeOrEnqueue: jest.fn().mockResolvedValue({ kind: 'execute', events: [] }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    mcpService.getAgentTools.mockResolvedValue({
      tools: [],
      bindings: new Map(),
      errors: [],
    });
    connectors.listActiveLivePlugins.mockResolvedValue([]);
    connectors.listActiveGooglePlugins.mockResolvedValue([]);
    connectors.getGithubCapabilities.mockResolvedValue(null);
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ChatAgentService,
        { provide: WebSearchService, useValue: webSearch },
        { provide: FilesService, useValue: filesService },
        { provide: AiProviderClient, useValue: aiProvider },
        { provide: ProvidersService, useValue: providersService },
        { provide: McpService, useValue: mcpService },
        { provide: ConnectorsService, useValue: connectors },
        { provide: GoogleToolsExecutor, useValue: googleTools },
        { provide: GithubToolsExecutor, useValue: githubTools },
        { provide: ConnectorSupervisionService, useValue: supervision },
      ],
    }).compile();

    service = module.get(ChatAgentService);
  });

  const baseInput = {
    organizationId: 'org-1',
    userId: 'user-1',
    provider: AiProvider.OPENAI,
    apiKey: 'key',
    model: 'gpt-5.6-luna',
  };

  it('lets the model call web_search then read_url', async () => {
    aiProvider.completeWithTools
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [
          { id: '1', name: 'web_search', arguments: { query: 'example.com' } },
        ],
        promptTokens: 1,
        completionTokens: 1,
      })
      .mockResolvedValueOnce({
        content: '',
        toolCalls: [
          {
            id: '2',
            name: 'read_url',
            arguments: { url: 'https://example.com' },
          },
        ],
        promptTokens: 1,
        completionTokens: 1,
      })
      .mockResolvedValueOnce({
        content: 'OK',
        toolCalls: [],
        promptTokens: 1,
        completionTokens: 1,
      });
    webSearch.search.mockResolvedValue([
      {
        id: 'web-1',
        title: 'Example',
        url: 'https://example.com',
        snippet: 'Snippet',
      },
    ]);
    webSearch.readUrl.mockResolvedValue('Full page body');
    filesService.searchWorkspaceFiles.mockResolvedValue([]);

    const result = await service.collectContext({
      ...baseInput,
      query: 'What does example.com sell?',
      webSearch: true,
    });

    expect(webSearch.search).toHaveBeenCalledWith('example.com');
    expect(webSearch.readUrl).toHaveBeenCalledWith('https://example.com');
    expect(result.context).toContain('Full page text');
    expect(result.hadResults).toBe(true);
  });

  it('falls back to heuristics when tool calling fails', async () => {
    aiProvider.completeWithTools.mockRejectedValue(new Error('no tools'));
    filesService.searchWorkspaceFiles.mockResolvedValue([
      {
        id: 'file-1',
        filename: 'notes.txt',
        snippet: 'billing policy',
        excerpt: 'Our billing policy is monthly.',
      },
    ]);

    const result = await service.collectContext({
      ...baseInput,
      query: 'billing policy',
      webSearch: false,
    });

    expect(filesService.searchWorkspaceFiles).toHaveBeenCalled();
    expect(result.context).toContain('notes.txt');
  });

  it('surfaces MCP inventory and ready events when servers are selected', async () => {
    mcpService.getAgentTools.mockResolvedValue({
      tools: [
        {
          name: 'mcp_clabcdefgh_echo',
          description: '[MCP: Playground] Echo nested payload',
          parameters: {
            type: 'object',
            properties: {
              payload: { type: 'string', description: 'JSON object' },
            },
            required: ['payload'],
          },
        },
      ],
      bindings: new Map([
        [
          'mcp_clabcdefgh_echo',
          {
            agentName: 'mcp_clabcdefgh_echo',
            serverId: 'clabcdefghij',
            serverName: 'Playground',
            toolName: 'echo',
            url: 'https://mcp.example.com',
          },
        ],
      ]),
      errors: [],
    });
    aiProvider.completeWithTools.mockResolvedValue({
      content: 'OK',
      toolCalls: [],
      promptTokens: 1,
      completionTokens: 1,
    });

    const result = await service.collectContext({
      ...baseInput,
      query: 'what capabilities does my mcp tool have',
      webSearch: false,
      mcpServerIds: ['clabcdefghij'],
    });

    expect(result.events.some((event) => event.type === 'tool' && event.title === 'MCP tools ready')).toBe(
      true,
    );
    expect(result.context).toContain(
      'External MCP capabilities available this turn',
    );
    expect(result.context).toContain('Playground · echo');
    expect(result.context).not.toContain('mcp_clabcdefgh_echo:');
  });

  it('emits MCP error events when selected servers fail to load', async () => {
    mcpService.getAgentTools.mockResolvedValue({
      tools: [],
      bindings: new Map(),
      errors: [
        {
          serverId: 'clabcdefghij',
          serverName: 'Playground',
          message: 'Could not connect to MCP server',
        },
      ],
    });
    aiProvider.completeWithTools.mockResolvedValue({
      content: 'OK',
      toolCalls: [],
      promptTokens: 1,
      completionTokens: 1,
    });

    const result = await service.collectContext({
      ...baseInput,
      query: 'use mcp',
      webSearch: false,
      mcpServerIds: ['clabcdefghij'],
    });

    expect(
      result.events.some(
        (event) =>
          event.type === 'tool' &&
          event.status === 'error' &&
          event.title === 'MCP: Playground',
      ),
    ).toBe(true);
  });

  it('does not create a GitHub repo when Administration is not granted', async () => {
    connectors.listActiveLivePlugins.mockResolvedValue([
      ConnectorProvider.GITHUB,
    ]);
    connectors.getGithubCapabilities.mockResolvedValue({
      fetchedAt: new Date().toISOString(),
      permissions: { metadata: 'read', contents: 'write' },
      installationIds: [11],
      source: 'live',
      allowedTools: [
        'github_repo_list',
        'github_repo_get',
        'github_file_get',
        'github_file_list',
        'github_file_upsert',
      ],
    });
    aiProvider.completeWithTools.mockResolvedValue({
      content: 'OK',
      toolCalls: [],
      promptTokens: 1,
      completionTokens: 1,
    });

    const result = await service.collectContext({
      ...baseInput,
      query: 'create a new private github repository named smoke-demo',
      webSearch: false,
    });

    expect(githubTools.execute).not.toHaveBeenCalled();
    expect(result.context).toMatch(/github_repo_create is not granted/i);
    expect(result.context).toMatch(/Administration/i);
    expect(result.context).not.toMatch(/github_repo_delete is available/i);
  });

  it('runs github_repo_create when Administration write is granted', async () => {
    connectors.listActiveLivePlugins.mockResolvedValue([
      ConnectorProvider.GITHUB,
    ]);
    connectors.getGithubCapabilities.mockResolvedValue({
      fetchedAt: new Date().toISOString(),
      permissions: { metadata: 'read', administration: 'write' },
      installationIds: [11],
      source: 'live',
      allowedTools: [
        'github_repo_list',
        'github_repo_get',
        'github_repo_create',
        'github_repo_delete',
      ],
    });
    githubTools.execute.mockResolvedValue({
      events: [],
      text: 'Repository created.\n{"fullName":"acme/smoke-demo"}',
      hadResults: true,
    });

    const result = await service.collectContext({
      ...baseInput,
      query: 'create a new private github repository named smoke-demo',
      webSearch: false,
    });

    expect(githubTools.execute).toHaveBeenCalledWith(
      'github_repo_create',
      expect.objectContaining({ name: 'smoke-demo' }),
      'org-1',
      'user-1',
      expect.any(Object),
    );
    expect(result.context).toMatch(/github_repo_delete is available/i);
    expect(result.context).toContain('Repository created.');
  });

  it('opens a PR and queues merge approval when landing a branch', async () => {
    connectors.listActiveLivePlugins.mockResolvedValue([
      ConnectorProvider.GITHUB,
    ]);
    connectors.getGithubCapabilities.mockResolvedValue({
      fetchedAt: new Date().toISOString(),
      permissions: { metadata: 'read', pull_requests: 'write' },
      installationIds: [],
      source: 'oauth',
      allowedTools: [
        'github_repo_list',
        'github_repo_get',
        'github_pr_list',
        'github_pr_create',
        'github_pr_merge',
        'github_branch_list',
      ],
    });
    githubTools.execute.mockImplementation(async (name: string) => {
      if (name === 'github_branch_list') {
        return {
          events: [],
          text: '- main (aaa1111)\n- docs/update-readme (bbb2222)',
          hadResults: true,
        };
      }
      if (name === 'github_pr_list') {
        return { events: [], text: '', hadResults: true };
      }
      if (name === 'github_pr_create') {
        return {
          events: [
            {
              type: 'approval_required',
              requestId: 'req-pr',
              title: 'Create pull request',
              summary: 'Open PR',
              consequences: 'A pull request will be opened.',
              risk: 'LOW_RISK',
              expiresAt: new Date().toISOString(),
              provider: ConnectorProvider.GITHUB,
              toolName: 'github_pr_create',
            },
          ],
          text: 'Awaiting user approval for "Open PR Merge docs/update-readme into main"',
          hadResults: true,
        };
      }
      return { events: [], text: '', hadResults: true };
    });

    const result = await service.collectContext({
      ...baseInput,
      query:
        'https://github.com/ma0621450/mern-auth-ts has docs/update-readme — push that branch to main',
      webSearch: false,
    });

    expect(aiProvider.completeWithTools).not.toHaveBeenCalled();
    expect(githubTools.execute).toHaveBeenCalledWith(
      'github_pr_create',
      expect.objectContaining({
        owner: 'ma0621450',
        repo: 'mern-auth-ts',
        head: 'docs/update-readme',
        base: 'main',
        thenMerge: true,
      }),
      'org-1',
      'user-1',
      expect.any(Object),
    );
    expect(githubTools.execute).not.toHaveBeenCalledWith(
      'github_pr_merge',
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(result.events.some((event) => event.type === 'approval_required')).toBe(
      true,
    );
    expect(result.context).toMatch(/Awaiting user approval/i);
  });

  it('queues GitHub delete for "Can you delete this repo" instead of targeting you', async () => {
    connectors.listActiveLivePlugins.mockResolvedValue([
      ConnectorProvider.GITHUB,
      ConnectorProvider.GOOGLE_DRIVE,
    ]);
    connectors.listActiveGooglePlugins.mockResolvedValue([
      ConnectorProvider.GOOGLE_DRIVE,
    ]);
    connectors.getGithubCapabilities.mockResolvedValue({
      fetchedAt: new Date().toISOString(),
      permissions: { metadata: 'read', administration: 'write' },
      installationIds: [],
      source: 'oauth',
      allowedTools: [
        'github_repo_list',
        'github_repo_get',
        'github_repo_delete',
      ],
    });
    githubTools.execute.mockImplementation(async (name: string) => {
      if (name === 'github_repo_list') {
        return {
          events: [],
          text: 'GitHub results (live) — 1 repository\n- **ma0621450/createdbypromplex** (public)',
          hadResults: true,
        };
      }
      if (name === 'github_repo_delete') {
        return {
          events: [
            {
              type: 'approval_required',
              requestId: 'req-del',
              title: 'Delete repository',
              summary: 'Delete ma0621450/createdbypromplex',
              consequences: 'The repository will be permanently deleted.',
              risk: 'HIGH_RISK',
              expiresAt: new Date().toISOString(),
              provider: ConnectorProvider.GITHUB,
              toolName: 'github_repo_delete',
            },
          ],
          text: 'Awaiting user approval for deleting ma0621450/createdbypromplex',
          hadResults: true,
        };
      }
      return { events: [], text: '', hadResults: true };
    });

    const result = await service.collectContext({
      ...baseInput,
      query: 'Can you delete this repo',
      webSearch: false,
      recentMessages: [
        {
          role: 'user',
          content:
            'Can you create a repo on my github account named "CreatedByPromplex"',
        },
        {
          role: 'assistant',
          content:
            'A repository named CreatedByPromplex already exists on this GitHub account.',
        },
      ],
    });

    expect(aiProvider.completeWithTools).not.toHaveBeenCalled();
    expect(googleTools.execute).not.toHaveBeenCalled();
    expect(githubTools.execute).toHaveBeenCalledWith(
      'github_repo_delete',
      expect.objectContaining({
        owner: 'ma0621450',
        repo: 'createdbypromplex',
      }),
      'org-1',
      'user-1',
      expect.any(Object),
    );
    expect(githubTools.execute).not.toHaveBeenCalledWith(
      'github_repo_delete',
      expect.objectContaining({ repo: 'you' }),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
    expect(result.events.some((event) => event.type === 'approval_required')).toBe(
      true,
    );
  });

  it('treats "please delete it" as GitHub delete after a repo URL, not Drive', async () => {
    connectors.listActiveLivePlugins.mockResolvedValue([
      ConnectorProvider.GITHUB,
      ConnectorProvider.GOOGLE_DRIVE,
    ]);
    connectors.listActiveGooglePlugins.mockResolvedValue([
      ConnectorProvider.GOOGLE_DRIVE,
    ]);
    connectors.getGithubCapabilities.mockResolvedValue({
      fetchedAt: new Date().toISOString(),
      permissions: { metadata: 'read', administration: 'write' },
      installationIds: [],
      source: 'oauth',
      allowedTools: [
        'github_repo_list',
        'github_repo_get',
        'github_repo_delete',
      ],
    });
    githubTools.execute.mockResolvedValue({
      events: [
        {
          type: 'approval_required',
          requestId: 'req-del-2',
          title: 'Delete repository',
          summary: 'Delete ma0621450/createdbypromplex',
          consequences: 'The repository will be permanently deleted.',
          risk: 'HIGH_RISK',
          expiresAt: new Date().toISOString(),
          provider: ConnectorProvider.GITHUB,
          toolName: 'github_repo_delete',
        },
      ],
      text: 'Awaiting user approval for deleting ma0621450/createdbypromplex',
      hadResults: true,
    });

    const result = await service.collectContext({
      ...baseInput,
      query: 'please delete it',
      webSearch: false,
      recentMessages: [
        {
          role: 'user',
          content:
            'but this repo exists https://github.com/ma0621450/createdbypromplex',
        },
      ],
    });

    expect(googleTools.execute).not.toHaveBeenCalled();
    expect(githubTools.execute).toHaveBeenCalledWith(
      'github_repo_delete',
      expect.objectContaining({
        owner: 'ma0621450',
        repo: 'createdbypromplex',
      }),
      'org-1',
      'user-1',
      expect.any(Object),
    );
    expect(result.context).not.toMatch(/Could not identify which Drive file/i);
    expect(result.events.some((event) => event.type === 'approval_required')).toBe(
      true,
    );
  });
});
