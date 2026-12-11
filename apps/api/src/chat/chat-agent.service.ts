import { Injectable } from '@nestjs/common';
import { AiProvider } from '@contexual/database';
import type { ChatStreamEvent } from './chat.types';
import { WebSearchService } from './web-search.service';
import { FilesService } from '../files/files.service';
import { AiProviderClient } from './ai-provider.client';
import { ProvidersService } from '../providers/providers.service';
import { McpService, type McpToolBinding } from '../mcp/mcp.service';
import type { ChatCompletionMessage } from './openai.client';
import {
  isBuiltinAgentTool,
  toolsForTurn,
  type AgentToolDefinition,
  type AgentToolName,
  type BuiltinAgentToolName,
} from './chat-tools';
import { planAgentTools } from './chat-agent.plan';

export { planAgentTools } from './chat-agent.plan';

const MAX_TOOL_ROUNDS = 4;

@Injectable()
export class ChatAgentService {
  constructor(
    private readonly webSearch: WebSearchService,
    private readonly filesService: FilesService,
    private readonly aiProvider: AiProviderClient,
    private readonly providersService: ProvidersService,
    private readonly mcpService: McpService,
  ) {}

  async collectContext(input: {
    query: string;
    organizationId: string;
    userId: string;
    webSearch: boolean;
    mcpServerIds?: string[];
    folderFileIds?: string[];
    clientId?: string | null;
    provider: AiProvider;
    apiKey: string;
    model: string;
    baseUrl?: string | null;
    signal?: AbortSignal;
  }): Promise<{
    context: string;
    events: ChatStreamEvent[];
    webSearchActive: boolean;
    hadResults: boolean;
  }> {
    const mcpRequested = (input.mcpServerIds?.length ?? 0) > 0;
    try {
      return await this.collectWithNativeTools(input);
    } catch (error) {
      const heuristic = await this.collectHeuristicContext(input);
      if (mcpRequested) {
        const detail =
          error instanceof Error
            ? error.message.slice(0, 160)
            : 'Tool loop failed';
        heuristic.events.unshift({
          type: 'tool',
          title: 'MCP tools',
          status: 'error',
          detail,
        });
      }
      return heuristic;
    }
  }

  private async collectWithNativeTools(input: {
    query: string;
    organizationId: string;
    userId: string;
    webSearch: boolean;
    mcpServerIds?: string[];
    folderFileIds?: string[];
    clientId?: string | null;
    provider: AiProvider;
    apiKey: string;
    model: string;
    baseUrl?: string | null;
    signal?: AbortSignal;
  }) {
    const events: ChatStreamEvent[] = [];
    const mcp = await this.mcpService.getAgentTools(
      input.organizationId,
      input.mcpServerIds ?? [],
    );

    for (const error of mcp.errors) {
      events.push({
        type: 'tool',
        title: `MCP: ${error.serverName}`,
        status: 'error',
        detail: error.message.slice(0, 160),
      });
    }

    if (mcp.tools.length > 0) {
      events.push({
        type: 'tool',
        title: 'MCP tools ready',
        status: 'done',
        detail: `${mcp.tools.length} tool${mcp.tools.length === 1 ? '' : 's'} available`,
      });
    } else if ((input.mcpServerIds?.length ?? 0) > 0 && mcp.errors.length === 0) {
      events.push({
        type: 'tool',
        title: 'MCP tools',
        status: 'error',
        detail: 'Selected servers produced no usable tools',
      });
    }

    const builtinTools = toolsForTurn(input.webSearch);
    const toolsWithMcp: AgentToolDefinition[] = [
      ...builtinTools,
      ...mcp.tools,
    ];

    try {
      const result = await this.runToolLoop(
        input,
        toolsWithMcp,
        mcp.bindings,
        events,
      );
      if (mcp.tools.length > 0) {
        const inventory = this.mcpInventoryContext(mcp.tools);
        return {
          ...result,
          context: [inventory, result.context].filter(Boolean).join('\n\n'),
          hadResults: true,
        };
      }
      return result;
    } catch (error) {
      if (mcp.tools.length === 0) throw error;
      events.push({
        type: 'tool',
        title: 'MCP tools',
        status: 'error',
        detail: `Provider rejected MCP tool schemas; retrying without them. ${
          error instanceof Error ? error.message.slice(0, 100) : ''
        }`.trim(),
      });
      return this.runToolLoop(input, builtinTools, new Map(), events);
    }
  }

  private async runToolLoop(
    input: {
      query: string;
      organizationId: string;
      userId: string;
      webSearch: boolean;
      folderFileIds?: string[];
      clientId?: string | null;
      provider: AiProvider;
      apiKey: string;
      model: string;
      baseUrl?: string | null;
      signal?: AbortSignal;
    },
    tools: AgentToolDefinition[],
    mcpBindings: Map<string, McpToolBinding>,
    seedEvents: ChatStreamEvent[],
  ) {
    const events = [...seedEvents];
    const parts: string[] = [];
    let hadResults = false;
    const mcpSummary =
      tools.filter((tool) => String(tool.name).startsWith('mcp_')).length > 0
        ? [
            'External MCP tools are available via the native tool-calling API only.',
            'When the user asks what MCP tools/capabilities are available, answer from the tool list without calling search_files.',
            'Prefer MCP tools when the user asks for data those tools provide.',
            'Never print <tool> tags, JSON tool envelopes, or internal tool ids in your reply text.',
          ].join(' ')
        : '';

    const messages: ChatCompletionMessage[] = [
      {
        role: 'system',
        content: [
          'You can call tools before answering.',
          input.webSearch
            ? 'Use web_search and read_url for live or URL-specific facts. You may search again with a better query if the first results are weak.'
            : 'Do not claim to have searched the live web. You may search workspace files.',
          'Use search_files when the question may be answered by uploaded workspace documents.',
          mcpSummary,
          'If no tool is needed, reply with a short OK and no tool calls so the main model can answer.',
        ]
          .filter(Boolean)
          .join(' '),
      },
      { role: 'user', content: input.query },
    ];

    const embeddingKey = await this.embeddingKey(
      input.organizationId,
      input.provider,
      input.apiKey,
    );

    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      if (input.signal?.aborted) break;
      const decision = await this.aiProvider.completeWithTools(
        input.provider,
        input.apiKey,
        input.model,
        messages,
        tools,
        input.signal,
        input.baseUrl,
      );
      if (!decision.toolCalls.length) break;

      messages.push({
        role: 'assistant',
        content: decision.content || '(calling tools)',
      });

      const resultTexts: string[] = [];
      for (const call of decision.toolCalls) {
        const executed = await this.executeTool(
          call.name as AgentToolName,
          call.arguments,
          input,
          embeddingKey,
          mcpBindings,
        );
        events.push(...executed.events);
        if (executed.text) {
          parts.push(executed.text);
          const binding = mcpBindings.get(call.name);
          const label = binding
            ? `${binding.serverName} · ${binding.toolName}`
            : call.name;
          resultTexts.push(`${label}: ${executed.text}`);
          hadResults = executed.hadResults || hadResults;
        }
      }
      messages.push({
        role: 'user',
        content: `Tool results:\n${resultTexts.join('\n\n')}`,
      });
    }

    return {
      context: parts.join('\n\n'),
      events,
      webSearchActive: input.webSearch,
      hadResults,
    };
  }

  private mcpInventoryContext(tools: AgentToolDefinition[]): string {
    return [
      'External MCP capabilities available this turn (already wired in the product UI—do not invent tool-call markup in your answer):',
      ...tools.map((tool) => {
        const label = this.friendlyMcpLabel(String(tool.name), tool.description);
        const required = tool.parameters.required?.length
          ? ` Required inputs: ${tool.parameters.required.join(', ')}.`
          : '';
        return `- ${label}.${required}`;
      }),
    ].join('\n');
  }

  private friendlyMcpLabel(agentName: string, description: string): string {
    const mcpMatch = /^\[MCP:\s*([^\]]+)\]\s*(.*)$/i.exec(description.trim());
    if (mcpMatch) {
      const server = mcpMatch[1]?.trim() || 'MCP';
      const detail = mcpMatch[2]?.trim();
      const shortName = agentName.replace(/^mcp_[a-z0-9]+_/i, '');
      return detail
        ? `${server} · ${shortName}: ${detail}`
        : `${server} · ${shortName}`;
    }
    return agentName.replace(/^mcp_[a-z0-9]+_/i, '') || agentName;
  }

  private async embeddingKey(
    organizationId: string,
    provider: AiProvider,
    apiKey: string,
  ) {
    if (provider === AiProvider.OPENAI) return apiKey;
    const openai = await this.providersService.getDecryptedKey(
      organizationId,
      AiProvider.OPENAI,
    );
    return openai?.apiKey;
  }

  private async executeTool(
    name: AgentToolName,
    args: Record<string, unknown>,
    input: {
      organizationId: string;
      userId: string;
      folderFileIds?: string[];
      clientId?: string | null;
    },
    embeddingKey?: string,
    mcpBindings: Map<string, McpToolBinding> = new Map(),
  ): Promise<{
    events: ChatStreamEvent[];
    text: string;
    hadResults: boolean;
  }> {
    const mcpBinding = mcpBindings.get(name);
    if (mcpBinding) {
      return this.executeMcpTool(mcpBinding, args);
    }

    if (!isBuiltinAgentTool(name)) {
      return {
        events: [],
        text: `Unknown tool ${name}`,
        hadResults: false,
      };
    }

    return this.executeBuiltinTool(name, args, input, embeddingKey);
  }

  private async executeMcpTool(
    binding: McpToolBinding,
    args: Record<string, unknown>,
  ) {
    const title = `${binding.serverName}: ${binding.toolName}`;
    const events: ChatStreamEvent[] = [
      {
        type: 'tool',
        title,
        status: 'running',
        detail: binding.toolName.slice(0, 80),
      },
    ];
    try {
      const result = await this.mcpService.executeBoundTool(binding, args);
      events.push({
        type: 'tool',
        title,
        status: result.isError ? 'error' : 'done',
        detail: binding.serverName.slice(0, 80),
      });
      return {
        events,
        text: result.text || '(empty MCP result)',
        hadResults: !result.isError && Boolean(result.text),
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : 'MCP tool failed';
      events.push({
        type: 'tool',
        title,
        status: 'error',
        detail: message.slice(0, 120),
      });
      return {
        events,
        text: `MCP tool ${binding.toolName} failed: ${message}`,
        hadResults: false,
      };
    }
  }

  private async executeBuiltinTool(
    name: BuiltinAgentToolName,
    args: Record<string, unknown>,
    input: {
      organizationId: string;
      userId: string;
      folderFileIds?: string[];
      clientId?: string | null;
    },
    embeddingKey?: string,
  ): Promise<{
    events: ChatStreamEvent[];
    text: string;
    hadResults: boolean;
  }> {
    if (name === 'web_search') {
      const query = String(args.query ?? '').trim();
      const events: ChatStreamEvent[] = [
        {
          type: 'tool',
          title: 'Searching the web',
          status: 'running',
          detail: query.slice(0, 120),
        },
      ];
      const results = query ? await this.webSearch.search(query) : [];
      events.push({
        type: 'tool',
        title: 'Searching the web',
        status: results.length ? 'done' : 'error',
        detail: results.length ? `${results.length} sources` : 'No sources found',
      });
      for (const result of results) {
        events.push({
          type: 'citation',
          id: result.id,
          title: result.title,
          url: result.url,
          snippet: result.snippet,
        });
      }
      const text = results.length
        ? [
            'Web search results:',
            ...results.map(
              (result, index) =>
                `${index + 1}. ${result.title} (${result.url})\n${result.snippet}`,
            ),
          ].join('\n')
        : 'Web search returned no usable sources.';
      return { events, text, hadResults: results.length > 0 };
    }

    if (name === 'read_url') {
      const url = String(args.url ?? '').trim();
      const events: ChatStreamEvent[] = [
        {
          type: 'tool',
          title: 'Reading page',
          status: 'running',
          detail: url.slice(0, 80),
        },
      ];
      try {
        const body = url ? await this.webSearch.readUrl(url) : null;
        events.push({
          type: 'tool',
          title: 'Reading page',
          status: body ? 'done' : 'error',
          detail: url.slice(0, 80),
        });
        return {
          events,
          text: body
            ? `Full page text from ${url}:\n${body}`
            : `Could not read ${url}`,
          hadResults: Boolean(body),
        };
      } catch {
        events.push({
          type: 'tool',
          title: 'Reading page',
          status: 'error',
          detail: url,
        });
        return { events, text: `Could not read ${url}`, hadResults: false };
      }
    }

    const query = String(args.query ?? '').trim();
    const events: ChatStreamEvent[] = [
      {
        type: 'tool',
        title: 'Searching workspace files',
        status: 'running',
        detail: query.slice(0, 80),
      },
    ];
    const fileHits = query
      ? await this.filesService.searchWorkspaceFiles(
          input.organizationId,
          input.userId,
          query,
          5,
          input.folderFileIds?.length ? input.folderFileIds : undefined,
          embeddingKey,
          input.clientId ?? null,
        )
      : [];
    events.push({
      type: 'tool',
      title: 'Searching workspace files',
      status: 'done',
      detail: fileHits.length ? `${fileHits.length} matches` : 'No matches',
    });
    for (const hit of fileHits) {
      events.push({
        type: 'citation',
        id: `file-${hit.id}`,
        title: hit.filename,
        snippet: hit.snippet,
      });
    }
    const text = fileHits
      .map(
        (hit) =>
          `Workspace file "${hit.filename}" (matched your query):\n${hit.excerpt}`,
      )
      .join('\n\n');
    return { events, text, hadResults: fileHits.length > 0 };
  }

  private async collectHeuristicContext(input: {
    query: string;
    organizationId: string;
    userId: string;
    webSearch: boolean;
    folderFileIds?: string[];
    clientId?: string | null;
  }) {
    const events: ChatStreamEvent[] = [];
    const parts: string[] = [];
    let hadResults = false;
    const planned = planAgentTools(input.query, input.webSearch);

    for (const tool of planned) {
      const executed = await this.executeTool(
        tool.name,
        tool.name === 'read_url' ? { url: tool.url } : { query: tool.query },
        input,
      );
      events.push(...executed.events);
      if (executed.text) parts.push(executed.text);
      hadResults = executed.hadResults || hadResults;
    }

    return {
      context: parts.join('\n\n'),
      events,
      webSearchActive: input.webSearch,
      hadResults,
    };
  }
}
