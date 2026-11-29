import { BadRequestException } from '@nestjs/common';
import { McpService } from './mcp.service';

describe('McpService', () => {
  const prisma = {
    organizationMcpServer: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  };
  const encryption = {
    encrypt: jest.fn((plaintext: string) => ({
      ciphertext: `c:${plaintext}`,
      iv: 'iv',
    })),
    decrypt: jest.fn(({ ciphertext }: { ciphertext: string }) =>
      ciphertext.replace(/^c:/, ''),
    ),
  };
  const auditService = { record: jest.fn() };
  const mcpClient = {
    listTools: jest.fn(),
    callTool: jest.fn(),
  };

  const service = new McpService(
    prisma as never,
    encryption as never,
    auditService as never,
    mcpClient as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('namespaces MCP tool names for the agent loop', () => {
    expect(service.toAgentToolName('clxyz12345abcdef', 'get-issue')).toBe(
      'mcp_clxyz12345_get-issue',
    );
  });

  it('rejects non-http URLs on create', async () => {
    await expect(
      service.create('org-1', 'user-1', {
        name: 'Local',
        url: 'ftp://example.com/mcp',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mcpClient.listTools).not.toHaveBeenCalled();
  });

  it('creates a server after a successful probe', async () => {
    prisma.organizationMcpServer.findFirst.mockResolvedValue(null);
    mcpClient.listTools.mockResolvedValue([
      {
        name: 'search',
        description: 'Search docs',
        inputSchema: { type: 'object', properties: {}, required: [] },
      },
    ]);
    prisma.organizationMcpServer.create.mockResolvedValue({
      id: 'srv-1',
      name: 'Docs',
      url: 'https://mcp.example.com/sse',
      enabled: true,
    });

    const result = await service.create('org-1', 'user-1', {
      name: 'Docs',
      url: 'https://mcp.example.com/sse',
      headers: { Authorization: 'Bearer secret' },
    });

    expect(result.tools).toEqual(['search']);
    expect(encryption.encrypt).toHaveBeenCalled();
    expect(prisma.organizationMcpServer.create).toHaveBeenCalled();
    expect(auditService.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'mcp.connected' }),
    );
  });

  it('loads no MCP tools when no servers are selected', async () => {
    const { tools, bindings } = await service.getAgentTools('org-1', []);
    expect(tools).toHaveLength(0);
    expect(bindings.size).toBe(0);
    expect(prisma.organizationMcpServer.findMany).not.toHaveBeenCalled();
  });

  it('uses cached catalog without live rediscovery', async () => {
    prisma.organizationMcpServer.findMany.mockResolvedValue([
      {
        id: 'clabcdefghij',
        name: 'Docs',
        url: 'https://mcp.example.com',
        enabledTools: ['search'],
        toolsCatalog: [
          {
            name: 'search',
            description: 'Search docs',
            inputSchema: {
              type: 'object',
              properties: {
                query: { type: 'string', description: 'Query' },
              },
              required: ['query'],
            },
          },
          {
            name: 'ignored',
            description: 'Not allowlisted',
            inputSchema: { type: 'object', properties: {} },
          },
        ],
        headersCiphertext: null,
        headersIv: null,
      },
    ]);

    const { tools, bindings, errors } = await service.getAgentTools('org-1', [
      'clabcdefghij',
    ]);

    expect(mcpClient.listTools).not.toHaveBeenCalled();
    expect(errors).toHaveLength(0);
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe('mcp_clabcdefgh_search');
    expect(tools[0]?.description).toContain('[MCP: Docs]');
    expect(bindings.get('mcp_clabcdefgh_search')?.toolName).toBe('search');
  });

  it('reports an error when selected server discovery fails and cache is empty', async () => {
    prisma.organizationMcpServer.findMany.mockResolvedValue([
      {
        id: 'clabcdefghij',
        name: 'Docs',
        url: 'https://mcp.example.com',
        enabledTools: [],
        toolsCatalog: null,
        headersCiphertext: null,
        headersIv: null,
      },
    ]);
    mcpClient.listTools.mockRejectedValue(new Error('timeout'));
    prisma.organizationMcpServer.update.mockResolvedValue({});

    const { tools, errors } = await service.getAgentTools('org-1', [
      'clabcdefghij',
    ]);

    expect(tools).toHaveLength(0);
    expect(errors[0]?.message).toContain('timeout');
  });
});
