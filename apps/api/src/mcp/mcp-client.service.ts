import { Injectable, Logger } from '@nestjs/common';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export type McpDiscoveredTool = {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
};

export type McpCallResult = {
  text: string;
  isError: boolean;
};

const CLIENT_INFO = { name: 'promplex-ai', version: '1.0.0' } as const;
const CONNECT_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 30_000;

@Injectable()
export class McpClientService {
  private readonly logger = new Logger(McpClientService.name);

  async listTools(
    url: string,
    headers?: Record<string, string>,
  ): Promise<McpDiscoveredTool[]> {
    return this.withClient(url, headers, async (client) => {
      const listed = await client.listTools();
      return (listed.tools ?? []).map((tool) =>
        this.normalizeTool(tool as Record<string, unknown>),
      );
    });
  }

  async callTool(
    url: string,
    toolName: string,
    args: Record<string, unknown>,
    headers?: Record<string, string>,
  ): Promise<McpCallResult> {
    return this.withClient(url, headers, async (client) => {
      const result = await client.callTool(
        { name: toolName, arguments: args },
        undefined,
        { timeout: CALL_TIMEOUT_MS },
      );
      return {
        text: this.formatContent(result),
        isError: Boolean(
          result &&
            typeof result === 'object' &&
            'isError' in result &&
            result.isError,
        ),
      };
    });
  }

  private async withClient<T>(
    url: string,
    headers: Record<string, string> | undefined,
    fn: (client: Client) => Promise<T>,
  ): Promise<T> {
    const { client, close } = await this.connect(url, headers);
    try {
      return await fn(client);
    } finally {
      await close();
    }
  }

  private async connect(
    url: string,
    headers?: Record<string, string>,
  ): Promise<{ client: Client; close: () => Promise<void> }> {
    const endpoint = new URL(url);
    const requestInit =
      headers && Object.keys(headers).length > 0
        ? { headers: { ...headers } }
        : undefined;

    try {
      return await this.connectWith(
        () => new StreamableHTTPClientTransport(endpoint, { requestInit }),
      );
    } catch (streamableError) {
      this.logger.debug(
        `Streamable HTTP failed for ${url}; trying SSE. ${String(streamableError)}`,
      );
      try {
        return await this.connectWith(
          () => new SSEClientTransport(endpoint, { requestInit }),
        );
      } catch (sseError) {
        throw new Error(
          `Could not connect to MCP server: ${this.errorMessage(sseError)}`,
        );
      }
    }
  }

  private async connectWith(
    createTransport: () =>
      | StreamableHTTPClientTransport
      | SSEClientTransport,
  ): Promise<{ client: Client; close: () => Promise<void> }> {
    const client = new Client(CLIENT_INFO);
    const transport = createTransport();
    const connectPromise = client.connect(transport);
    await this.withTimeout(connectPromise, CONNECT_TIMEOUT_MS, 'MCP connect');
    return {
      client,
      close: async () => {
        try {
          await client.close();
        } catch {
          // Best-effort cleanup.
        }
      },
    };
  }

  private normalizeTool(tool: Record<string, unknown>): McpDiscoveredTool {
    const name = typeof tool.name === 'string' ? tool.name : 'unnamed';
    const description =
      typeof tool.description === 'string' && tool.description.trim()
        ? tool.description.trim()
        : `MCP tool ${name}`;
    const rawSchema =
      tool.inputSchema && typeof tool.inputSchema === 'object'
        ? (tool.inputSchema as Record<string, unknown>)
        : {};
    const properties =
      rawSchema.properties && typeof rawSchema.properties === 'object'
        ? (rawSchema.properties as Record<string, unknown>)
        : {};
    const required = Array.isArray(rawSchema.required)
      ? rawSchema.required.filter((item): item is string => typeof item === 'string')
      : undefined;

    return {
      name,
      description,
      inputSchema: {
        type: 'object',
        properties,
        ...(required ? { required } : {}),
      },
    };
  }

  private formatContent(result: unknown): string {
    if (!result || typeof result !== 'object') {
      return String(result ?? '');
    }
    const content = (result as { content?: unknown }).content;
    if (!Array.isArray(content) || content.length === 0) {
      const structured = (result as { structuredContent?: unknown })
        .structuredContent;
      if (structured !== undefined) {
        return JSON.stringify(structured);
      }
      return '(empty MCP tool result)';
    }

    return content
      .map((part) => {
        if (!part || typeof part !== 'object') return String(part);
        const typed = part as { type?: string; text?: string; data?: unknown };
        if (typed.type === 'text' && typeof typed.text === 'string') {
          return typed.text;
        }
        return JSON.stringify(part);
      })
      .join('\n')
      .slice(0, 12_000);
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    ms: number,
    label: string,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`${label} timed out after ${ms}ms`)),
            ms,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private errorMessage(error: unknown): string {
    if (error instanceof Error && error.message) return error.message;
    return String(error);
  }
}
