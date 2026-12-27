import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '@contexual/database';
import { AuditService } from '../audit/audit.service';
import { EncryptionService } from '../common/crypto/encryption.service';
import { PrismaService } from '../database/prisma.service';
import type { AgentToolDefinition } from '../chat/chat-tools';
import {
  McpClientService,
  type McpDiscoveredTool,
} from './mcp-client.service';
import {
  parseToolsCatalog,
  reviveMcpArguments,
  toSafeAgentParameters,
} from './mcp-schema.util';

export type McpServerStatus = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  enabledTools: string[];
  toolCount: number;
  tools: Array<{ name: string; description: string }>;
  hasHeaders: boolean;
  lastError: string | null;
  lastConnectedAt: Date | null;
  connectedAt: Date;
  connectedByName: string | null;
};

export type McpAgentLoadError = {
  serverId: string;
  serverName: string;
  message: string;
};

export type McpToolBinding = {
  agentName: string;
  serverId: string;
  serverName: string;
  toolName: string;
  url: string;
  headers?: Record<string, string>;
};

const MAX_MCP_TOOLS_PER_TURN = 32;
const HEADER_KEY_MAX = 64;
const HEADER_VALUE_MAX = 2048;
const MAX_HEADERS = 20;

@Injectable()
export class McpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly auditService: AuditService,
    private readonly mcpClient: McpClientService,
  ) {}

  async list(organizationId: string): Promise<{ servers: McpServerStatus[] }> {
    const servers = await this.prisma.organizationMcpServer.findMany({
      where: { organizationId },
      orderBy: { connectedAt: 'asc' },
      select: {
        id: true,
        name: true,
        url: true,
        enabled: true,
        enabledTools: true,
        toolsCatalog: true,
        headersCiphertext: true,
        lastError: true,
        lastConnectedAt: true,
        connectedAt: true,
        connectedBy: { select: { name: true } },
      },
    });

    return {
      servers: servers.map((server) => {
        const catalog = parseToolsCatalog(server.toolsCatalog);
        return {
          id: server.id,
          name: server.name,
          url: server.url,
          enabled: server.enabled,
          enabledTools: server.enabledTools,
          toolCount: catalog.length,
          tools: catalog.map((tool) => ({
            name: tool.name,
            description: tool.description,
          })),
          hasHeaders: Boolean(server.headersCiphertext),
          lastError: server.lastError,
          lastConnectedAt: server.lastConnectedAt,
          connectedAt: server.connectedAt,
          connectedByName: server.connectedBy?.name ?? null,
        };
      }),
    };
  }

  async create(
    organizationId: string,
    userId: string,
    input: {
      name: string;
      url: string;
      headers?: Record<string, string>;
      enabledTools?: string[];
      enabled?: boolean;
    },
  ) {
    const name = this.normalizeName(input.name);
    const url = this.normalizeUrl(input.url);
    const headers = this.normalizeHeaders(input.headers);
    const enabledTools = this.normalizeToolAllowlist(input.enabledTools);
    const enabled = input.enabled !== false;

    await this.assertUniqueName(organizationId, name);
    const discovered = await this.probeConnection(url, headers);

    const encrypted = headers
      ? this.encryption.encrypt(JSON.stringify(headers))
      : null;
    const now = new Date();

    const created = await this.prisma.organizationMcpServer.create({
      data: {
        organizationId,
        name,
        url,
        headersCiphertext: encrypted?.ciphertext,
        headersIv: encrypted?.iv,
        enabled,
        enabledTools,
        toolsCatalog: this.toCatalogJson(discovered),
        lastError: null,
        lastConnectedAt: now,
        connectedById: userId,
        connectedAt: now,
      },
      select: { id: true, name: true, url: true, enabled: true },
    });

    await this.auditService.record({
      organizationId,
      actorId: userId,
      action: 'mcp.connected',
      details: {
        serverId: created.id,
        name: created.name,
        url: created.url,
        toolCount: discovered.length,
        enabledTools,
      },
    });

    return {
      ...created,
      tools: discovered.map((tool) => tool.name),
    };
  }

  async update(
    organizationId: string,
    userId: string,
    serverId: string,
    input: {
      name?: string;
      url?: string;
      headers?: Record<string, string> | null;
      enabledTools?: string[];
      enabled?: boolean;
    },
  ) {
    const existing = await this.requireServer(organizationId, serverId);

    const name =
      input.name !== undefined
        ? this.normalizeName(input.name)
        : existing.name;
    const url =
      input.url !== undefined ? this.normalizeUrl(input.url) : existing.url;

    if (name !== existing.name) {
      await this.assertUniqueName(organizationId, name, serverId);
    }

    let headers = this.decryptHeaders(existing);
    let headersTouched = false;
    if (input.headers === null) {
      headers = undefined;
      headersTouched = true;
    } else if (input.headers !== undefined) {
      headers = this.normalizeHeaders(input.headers);
      headersTouched = true;
    }

    const shouldProbe =
      input.url !== undefined || headersTouched || input.enabled !== false;
    let discovered: McpDiscoveredTool[] | undefined;
    if (shouldProbe && (input.enabled ?? existing.enabled)) {
      discovered = await this.probeConnection(url, headers);
    }

    const encrypted = headersTouched
      ? headers
        ? this.encryption.encrypt(JSON.stringify(headers))
        : { ciphertext: null, iv: null }
      : null;

    const updated = await this.prisma.organizationMcpServer.update({
      where: { id: serverId },
      data: {
        name,
        url,
        ...(headersTouched
          ? {
              headersCiphertext: encrypted?.ciphertext ?? null,
              headersIv: encrypted?.iv ?? null,
            }
          : {}),
        ...(input.enabledTools !== undefined
          ? { enabledTools: this.normalizeToolAllowlist(input.enabledTools) }
          : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(discovered
          ? {
              toolsCatalog: this.toCatalogJson(discovered),
              lastError: null,
              lastConnectedAt: new Date(),
            }
          : {}),
      },
      select: {
        id: true,
        name: true,
        url: true,
        enabled: true,
        enabledTools: true,
      },
    });

    await this.auditService.record({
      organizationId,
      actorId: userId,
      action: 'mcp.updated',
      details: {
        serverId: updated.id,
        name: updated.name,
        url: updated.url,
        enabled: updated.enabled,
        enabledTools: updated.enabledTools,
      },
    });

    return updated;
  }

  async remove(organizationId: string, userId: string, serverId: string) {
    const existing = await this.requireServer(organizationId, serverId);
    await this.prisma.organizationMcpServer.delete({
      where: { id: existing.id },
    });
    await this.auditService.record({
      organizationId,
      actorId: userId,
      action: 'mcp.disconnected',
      details: { serverId: existing.id, name: existing.name },
    });
    return { ok: true };
  }

  async testConnection(organizationId: string, serverId: string) {
    const existing = await this.requireServer(organizationId, serverId);
    const headers = this.decryptHeaders(existing);
    try {
      const tools = await this.probeConnection(existing.url, headers);
      await this.prisma.organizationMcpServer.update({
        where: { id: existing.id },
        data: {
          toolsCatalog: this.toCatalogJson(tools),
          lastError: null,
          lastConnectedAt: new Date(),
        },
      });
      return {
        ok: true as const,
        tools: tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
        })),
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'MCP connection failed';
      await this.prisma.organizationMcpServer.update({
        where: { id: existing.id },
        data: { lastError: message.slice(0, 500) },
      });
      throw new BadRequestException(message);
    }
  }

  /**
   * Loads tools for selected MCP servers. Prefers the cached catalog from
   * connect/test; live rediscovery only when the cache is empty.
   */
  async getAgentTools(
    organizationId: string,
    serverIds: string[] = [],
  ): Promise<{
    tools: AgentToolDefinition[];
    bindings: Map<string, McpToolBinding>;
    errors: McpAgentLoadError[];
  }> {
    const selectedIds = [
      ...new Set(serverIds.map((id) => id.trim()).filter(Boolean)),
    ];
    if (selectedIds.length === 0) {
      return { tools: [], bindings: new Map(), errors: [] };
    }

    const servers = await this.prisma.organizationMcpServer.findMany({
      where: {
        organizationId,
        enabled: true,
        id: { in: selectedIds },
      },
      orderBy: { connectedAt: 'asc' },
      select: {
        id: true,
        name: true,
        url: true,
        enabledTools: true,
        toolsCatalog: true,
        headersCiphertext: true,
        headersIv: true,
      },
    });

    const missing = selectedIds.filter(
      (id) => !servers.some((server) => server.id === id),
    );
    const errors: McpAgentLoadError[] = missing.map((serverId) => ({
      serverId,
      serverName: serverId,
      message: 'Selected MCP server is missing or disabled',
    }));

    const tools: AgentToolDefinition[] = [];
    const bindings = new Map<string, McpToolBinding>();

    for (const server of servers) {
      if (tools.length >= MAX_MCP_TOOLS_PER_TURN) break;
      const headers = this.decryptHeaders(server);
      let discovered = parseToolsCatalog(server.toolsCatalog);

      if (discovered.length === 0) {
        try {
          discovered = await this.mcpClient.listTools(server.url, headers);
          await this.prisma.organizationMcpServer.update({
            where: { id: server.id },
            data: {
              toolsCatalog: this.toCatalogJson(discovered),
              lastError: null,
              lastConnectedAt: new Date(),
            },
          });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : 'MCP discovery failed';
          await this.prisma.organizationMcpServer.update({
            where: { id: server.id },
            data: { lastError: message.slice(0, 500) },
          });
          errors.push({
            serverId: server.id,
            serverName: server.name,
            message,
          });
          continue;
        }
      }

      if (discovered.length === 0) {
        errors.push({
          serverId: server.id,
          serverName: server.name,
          message: 'MCP server advertised no tools',
        });
        continue;
      }

      const allowlist = new Set(server.enabledTools);
      let added = 0;
      for (const tool of discovered) {
        if (tools.length >= MAX_MCP_TOOLS_PER_TURN) break;
        if (allowlist.size > 0 && !allowlist.has(tool.name)) continue;

        const agentName = this.toAgentToolName(server.id, tool.name);
        if (bindings.has(agentName)) continue;

        bindings.set(agentName, {
          agentName,
          serverId: server.id,
          serverName: server.name,
          toolName: tool.name,
          url: server.url,
          headers,
        });
        tools.push({
          name: agentName,
          description: `[MCP: ${server.name}] ${tool.description}`,
          parameters: toSafeAgentParameters(tool.inputSchema),
        });
        added += 1;
      }

      if (added === 0) {
        errors.push({
          serverId: server.id,
          serverName: server.name,
          message:
            allowlist.size > 0
              ? 'No allowlisted tools matched the server catalog'
              : 'No usable tools after schema sanitization',
        });
      }
    }

    return { tools, bindings, errors };
  }

  async executeBoundTool(
    binding: McpToolBinding,
    args: Record<string, unknown>,
  ) {
    return this.mcpClient.callTool(
      binding.url,
      binding.toolName,
      reviveMcpArguments(args),
      binding.headers,
    );
  }

  /**
   * Re-resolve an MCP agent tool by name after approval (no headers stored
   * on the action request).
   */
  async executeApprovedAgentTool(
    organizationId: string,
    agentName: string,
    args: Record<string, unknown>,
  ) {
    const serverIdHint =
      typeof args.__mcpServerId === 'string' ? args.__mcpServerId : null;
    const toolNameHint =
      typeof args.__mcpToolName === 'string' ? args.__mcpToolName : null;

    const servers = await this.prisma.organizationMcpServer.findMany({
      where: {
        organizationId,
        enabled: true,
        ...(serverIdHint ? { id: serverIdHint } : {}),
      },
      select: {
        id: true,
        name: true,
        url: true,
        toolsCatalog: true,
        headersCiphertext: true,
        headersIv: true,
        enabledTools: true,
      },
    });

    for (const server of servers) {
      const headers = this.decryptHeaders(server);
      const discovered = parseToolsCatalog(server.toolsCatalog);
      for (const tool of discovered) {
        const name = this.toAgentToolName(server.id, tool.name);
        if (name !== agentName) continue;

        const cleanArgs = { ...args };
        delete cleanArgs.__mcpServerId;
        delete cleanArgs.__mcpToolName;
        delete cleanArgs.__supervisionBypass;

        return this.executeBoundTool(
          {
            agentName: name,
            serverId: server.id,
            serverName: server.name,
            toolName: tool.name,
            url: server.url,
            headers,
          },
          cleanArgs,
        );
      }

      // Fallback: if catalog missing the tool but we have a hint, call by hint.
      if (toolNameHint && (!serverIdHint || server.id === serverIdHint)) {
        const cleanArgs = { ...args };
        delete cleanArgs.__mcpServerId;
        delete cleanArgs.__mcpToolName;
        delete cleanArgs.__supervisionBypass;
        return this.executeBoundTool(
          {
            agentName,
            serverId: server.id,
            serverName: server.name,
            toolName: toolNameHint,
            url: server.url,
            headers,
          },
          cleanArgs,
        );
      }
    }

    throw new BadRequestException(
      `Could not resolve MCP tool ${agentName} for approved execution`,
    );
  }

  toAgentToolName(serverId: string, toolName: string): string {
    const safeTool = toolName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40);
    return `mcp_${serverId.slice(0, 10)}_${safeTool}`.slice(0, 64);
  }

  /** Prisma Json fields reject non-plain SDK objects; round-trip to plain JSON. */
  private toCatalogJson(
    tools: McpDiscoveredTool[],
  ): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(tools)) as Prisma.InputJsonValue;
  }

  private async probeConnection(
    url: string,
    headers?: Record<string, string>,
  ): Promise<McpDiscoveredTool[]> {
    try {
      return await this.mcpClient.listTools(url, headers);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'MCP connection failed';
      throw new BadRequestException(message);
    }
  }

  private async requireServer(organizationId: string, serverId: string) {
    const existing = await this.prisma.organizationMcpServer.findFirst({
      where: { id: serverId, organizationId },
    });
    if (!existing) {
      throw new NotFoundException('MCP server not found');
    }
    return existing;
  }

  private async assertUniqueName(
    organizationId: string,
    name: string,
    excludeId?: string,
  ) {
    const clash = await this.prisma.organizationMcpServer.findFirst({
      where: {
        organizationId,
        name: { equals: name, mode: 'insensitive' },
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });
    if (clash) {
      throw new BadRequestException(
        'An MCP server with that name already exists in this organization.',
      );
    }
  }

  private normalizeName(name: string): string {
    const trimmed = name.trim().replace(/\s+/g, ' ');
    if (trimmed.length < 2) {
      throw new BadRequestException('Name must be at least 2 characters');
    }
    return trimmed.slice(0, 80);
  }

  private normalizeUrl(url: string): string {
    const trimmed = url.trim();
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new BadRequestException('URL must be a valid http(s) address');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BadRequestException('URL must use http or https');
    }
    return parsed.toString();
  }

  private normalizeHeaders(
    headers?: Record<string, string>,
  ): Record<string, string> | undefined {
    if (!headers) return undefined;
    const entries = Object.entries(headers);
    if (entries.length === 0) return undefined;
    if (entries.length > MAX_HEADERS) {
      throw new BadRequestException(`At most ${MAX_HEADERS} headers allowed`);
    }

    const normalized: Record<string, string> = {};
    for (const [rawKey, rawValue] of entries) {
      const key = String(rawKey ?? '').trim();
      const value = String(rawValue ?? '').trim();
      if (!key) continue;
      if (key.length > HEADER_KEY_MAX || value.length > HEADER_VALUE_MAX) {
        throw new BadRequestException('Header name or value is too long');
      }
      if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key)) {
        throw new BadRequestException(`Invalid header name: ${key}`);
      }
      normalized[key] = value;
    }
    return Object.keys(normalized).length > 0 ? normalized : undefined;
  }

  private normalizeToolAllowlist(tools?: string[]): string[] {
    if (!tools) return [];
    return [...new Set(tools.map((tool) => tool.trim()).filter(Boolean))];
  }

  private decryptHeaders(server: {
    headersCiphertext: string | null;
    headersIv: string | null;
  }): Record<string, string> | undefined {
    if (!server.headersCiphertext || !server.headersIv) return undefined;
    try {
      const raw = this.encryption.decrypt({
        ciphertext: server.headersCiphertext,
        iv: server.headersIv,
      });
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return undefined;
      }
      return this.normalizeHeaders(parsed as Record<string, string>);
    } catch {
      return undefined;
    }
  }

}
