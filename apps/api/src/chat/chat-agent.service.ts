import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { AiProvider, ConnectorProvider } from '@contexual/database';
import type { ChatStreamEvent } from './chat.types';
import { WebSearchService } from './web-search.service';
import { FilesService } from '../files/files.service';
import { ConnectorsService } from '../connectors/connectors.service';
import { AiProviderClient } from './ai-provider.client';
import { ProvidersService } from '../providers/providers.service';
import { McpService, type McpToolBinding } from '../mcp/mcp.service';
import type { ChatCompletionMessage } from './openai.client';
import {
  extractDriveTitle,
  extractEmailAddress,
  extractGithubBaseBranch,
  extractGithubCommitMessage,
  extractGithubCreateRepoDescription,
  extractGithubCreateRepoName,
  extractGithubCreateRepoPrivate,
  extractGithubDeleteRepoName,
  extractGithubRepoNameFromContext,
  extractGithubFileUpsertSpecs,
  extractGithubHeadBranch,
  extractGithubOwnerRepo,
  extractGithubPullNumber,
  extractGithubPullNumberFromToolText,
  findGithubOpenPrNumber,
  parseGithubBranchNamesFromContext,
  resolveGithubHeadBranch,
  resolveGithubRepoByName,
  GITHUB_KEY_FILE_CANDIDATES,
  githubToolsForQuery,
  googleToolsForQuery,
  hasGithubDeepContext,
  isBuiltinAgentTool,
  isGithubDeterministicMutationIntent,
  isGithubDeterministicReadIntent,
  isGithubFileWriteIntent,
  isGithubPrCreateIntent,
  isGithubPrLandTurn,
  isGithubPrMergeIntent,
  isGithubRepoCreateIntent,
  isGithubRepoDeleteTurn,
  isGithubRepoInspectIntent,
  isGithubRepoListIntent,
  isGithubToolName,
  isGmailSendIntent,
  isGmailTrashIntent,
  isGoogleCalendarCreateIntent,
  isGoogleCalendarDeleteIntent,
  isGoogleDeterministicMutationIntent,
  isGoogleDriveDeleteIntent,
  isGoogleDriveUpdateIntent,
  isGoogleDriveWriteIntent,
  parseGithubFullNamesFromContext,
  resolveGithubInspectTargets,
  shouldSkipLibrarySearchForGoogle,
  toolsForTurn,
  type AgentToolDefinition,
  type AgentToolName,
  type BuiltinAgentToolName,
} from './chat-tools';
import { planAgentTools } from './chat-agent.plan';
import { GoogleToolsExecutor } from './google-tools.executor';
import { GithubToolsExecutor } from './github-tools.executor';
import { ConnectorSupervisionService } from '../connector-supervision/connector-supervision.service';
import {
  fallbackGithubCapabilities,
  githubCapabilityInventoryText,
  githubPermissionDeniedMessage,
  toolsAllowedByPermissions,
  type GithubCapabilities,
} from './github-capabilities';
import type { GithubToolName } from './chat-tools';

export { planAgentTools } from './chat-agent.plan';

/** Enough rounds for ChatGPT-style list → get → files → read key files. */
const MAX_TOOL_ROUNDS = 8;

const GOOGLE_TOOL_PREFIXES = [
  'google_drive_',
  'gmail_',
  'google_calendar_',
] as const;

@Injectable()
export class ChatAgentService {
  constructor(
    private readonly webSearch: WebSearchService,
    private readonly filesService: FilesService,
    private readonly aiProvider: AiProviderClient,
    private readonly providersService: ProvidersService,
    private readonly mcpService: McpService,
    private readonly connectors: ConnectorsService,
    private readonly googleTools: GoogleToolsExecutor,
    private readonly githubTools: GithubToolsExecutor,
    private readonly supervision: ConnectorSupervisionService,
  ) {}

  async collectContext(input: {
    query: string;
    organizationId: string;
    userId: string;
    conversationId?: string;
    webSearch: boolean;
    mcpServerIds?: string[];
    folderFileIds?: string[];
    provider: AiProvider;
    apiKey: string;
    model: string;
    baseUrl?: string | null;
    signal?: AbortSignal;
    recentMessages?: Array<{ role: string; content: string }>;
  }): Promise<{
    context: string;
    events: ChatStreamEvent[];
    webSearchActive: boolean;
    hadResults: boolean;
  }> {
    const turnInput = { ...input, turnId: randomUUID() };
    const mcpRequested = (turnInput.mcpServerIds?.length ?? 0) > 0;
    const recentGithubText = (turnInput.recentMessages ?? [])
      .map((message) => message.content)
      .join('\n');
    let result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    };
    // GPT-5 reasoning models often cannot call function tools on chat/completions.
    // For clear Google/GitHub mutations, skip the native tool loop and run ensure helpers.
    if (
      isGoogleDeterministicMutationIntent(turnInput.query, recentGithubText) ||
      isGithubDeterministicMutationIntent(turnInput.query) ||
      isGithubPrLandTurn(turnInput.query, recentGithubText) ||
      isGithubRepoDeleteTurn(turnInput.query, recentGithubText)
    ) {
      result = {
        context: '',
        events: [],
        webSearchActive: turnInput.webSearch,
        hadResults: false,
      };
    } else {
      try {
        result = await this.collectWithNativeTools(turnInput);
      } catch (error) {
        result = await this.collectHeuristicContext(turnInput);
        if (mcpRequested) {
          const detail =
            error instanceof Error
              ? error.message.slice(0, 160)
              : 'Tool loop failed';
          result.events.unshift({
            type: 'tool',
            title: 'MCP tools',
            status: 'error',
            detail,
          });
        }
        const message =
          error instanceof Error ? error.message : 'Tool loop failed';
        // Never surface the known gpt-5 tools/reasoning limitation as a user error.
        if (!/reasoning_effort|function tools/i.test(message)) {
          result.events.unshift({
            type: 'tool',
            title: 'Agent tools',
            status: 'error',
            detail: `Tool loop failed; using fallback. ${message.slice(0, 120)}`,
          });
        }
      }
    }

    const connectedPlugins = await this.connectors.listActiveLivePlugins(
      turnInput.organizationId,
      turnInput.userId,
    );
    const githubAllowed = await this.resolveGithubAllowedTools(
      turnInput.organizationId,
      turnInput.userId,
      connectedPlugins,
    );
    result = await this.runGoogleEnsureHelpers(
      turnInput,
      connectedPlugins,
      result,
    );
    result = await this.ensureGithubMutations(
      turnInput,
      connectedPlugins,
      result,
      githubAllowed.set,
    );
    result = await this.ensureGithubToolsRan(
      turnInput,
      connectedPlugins,
      result,
      githubAllowed.set,
    );

    // When GitHub is connected, tell the answer model even if no tool ran yet.
    if (connectedPlugins.includes(ConnectorProvider.GITHUB)) {
      const inventory = githubCapabilityInventoryText(
        githubAllowed.set,
        githubAllowed.capabilities,
      );
      // Always refresh capability text so older turns cannot leave a stale
      // "no delete tool" impression in the model context.
      const withoutOldInventory = result.context
        .replace(
          /GitHub is connected for this user[\s\S]*?(?=\n\n(?=[A-Z])|$)/i,
          '',
        )
        .trim();
      result = {
        ...result,
        context: [inventory, withoutOldInventory].filter(Boolean).join('\n\n'),
        hadResults: true,
      };
    }

    return result;
  }

  private async resolveGithubAllowedTools(
    organizationId: string,
    userId: string,
    connectedPlugins: ConnectorProvider[],
  ): Promise<{
    set: Set<GithubToolName>;
    capabilities: GithubCapabilities;
  }> {
    if (!connectedPlugins.includes(ConnectorProvider.GITHUB)) {
      return {
        set: new Set(),
        capabilities: fallbackGithubCapabilities(),
      };
    }
    const caps = await this.connectors.getGithubCapabilities(
      organizationId,
      userId,
    );
    if (!caps) {
      const fallback = fallbackGithubCapabilities();
      return {
        set: toolsAllowedByPermissions(fallback),
        capabilities: fallback,
      };
    }
    return {
      set: new Set(caps.allowedTools),
      capabilities: {
        fetchedAt: caps.fetchedAt,
        permissions: caps.permissions,
        installationIds: caps.installationIds,
        source: caps.source,
      },
    };
  }

  private async runGoogleEnsureHelpers(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
      provider: AiProvider;
      apiKey: string;
      model: string;
      baseUrl?: string | null;
      signal?: AbortSignal;
      recentMessages?: Array<{ role: string; content: string }>;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
  ) {
    const run = async (
      title: string,
      fn: () => Promise<typeof result>,
    ) => {
      try {
        result = await fn();
      } catch (error) {
        const detail =
          error instanceof Error
            ? error.message.slice(0, 160)
            : 'Google action failed';
        const event: ChatStreamEvent = {
          type: 'tool',
          title,
          status: 'error',
          detail,
        };
        result = {
          ...result,
          events: [...result.events, event],
          context: [
            result.context,
            `${title} action failed: ${detail}. Tell the user what failed and how to fix it (reconnect the connector / check permissions).`,
          ]
            .filter(Boolean)
            .join('\n\n'),
          hadResults: true,
        };
      }
    };

    await run('Google Drive', () =>
      this.ensureGoogleDriveCreate(input, connectedPlugins, result),
    );
    await run('Google Drive', () =>
      this.ensureGoogleDriveDelete(input, connectedPlugins, result),
    );
    await run('Google Drive', () =>
      this.ensureGoogleDriveUpdate(input, connectedPlugins, result),
    );
    await run('Gmail', () =>
      this.ensureGmailSend(input, connectedPlugins, result),
    );
    await run('Gmail', () =>
      this.ensureGmailTrash(input, connectedPlugins, result),
    );
    await run('Google Calendar', () =>
      this.ensureCalendarCreate(input, connectedPlugins, result),
    );
    await run('Google Calendar', () =>
      this.ensureCalendarDelete(input, connectedPlugins, result),
    );
    await run('Google', () =>
      this.ensureGoogleToolsRan(input, connectedPlugins, result),
    );
    return result;
  }

  private async collectWithNativeTools(input: {
    query: string;
    organizationId: string;
    userId: string;
    conversationId?: string;
    turnId?: string;
    webSearch: boolean;
    mcpServerIds?: string[];
    folderFileIds?: string[];
    provider: AiProvider;
    apiKey: string;
    model: string;
    baseUrl?: string | null;
    signal?: AbortSignal;
    recentMessages?: Array<{ role: string; content: string }>;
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

    const connectedPlugins = await this.connectors.listActiveLivePlugins(
      input.organizationId,
      input.userId,
    );
    const githubAllowed = await this.resolveGithubAllowedTools(
      input.organizationId,
      input.userId,
      connectedPlugins,
    );
    const builtinTools = toolsForTurn(
      input.webSearch,
      connectedPlugins,
      input.query,
      githubAllowed.set,
    );
    const toolsWithMcp: AgentToolDefinition[] = [
      ...builtinTools,
      ...mcp.tools,
    ];

    try {
      let result = await this.runToolLoop(
        input,
        toolsWithMcp,
        mcp.bindings,
        events,
        connectedPlugins,
        githubAllowed.set,
      );
      result = await this.ensureGoogleToolsRan(input, connectedPlugins, result);
      result = await this.ensureGithubToolsRan(
        input,
        connectedPlugins,
        result,
        githubAllowed.set,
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
      const result = await this.runToolLoop(
        input,
        builtinTools,
        new Map(),
        events,
        connectedPlugins,
        githubAllowed.set,
      );
      return this.ensureGoogleToolsRan(input, connectedPlugins, result);
    }
  }

  /**
   * Explicit "create a Google Doc" requests must hit Drive — models often draft
   * in chat and skip the tool. Compose content and create when needed.
   */
  private async ensureGoogleDriveCreate(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
      provider: AiProvider;
      apiKey: string;
      model: string;
      baseUrl?: string | null;
      signal?: AbortSignal;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
  ) {
    if (!isGoogleDriveWriteIntent(input.query)) return result;
    if (/\b(delete|remove|trash|update|edit|rename)\b/i.test(input.query)) {
      return result;
    }
    const alreadyCreated =
      /Created Google Drive document successfully/i.test(result.context) ||
      result.events.some(
        (event) =>
          event.type === 'tool' &&
          event.title === 'Google Drive' &&
          event.status === 'done' &&
          /created google drive document successfully/i.test(event.detail ?? ''),
      );
    if (alreadyCreated) return result;

    if (!connectedPlugins.includes(ConnectorProvider.GOOGLE_DRIVE)) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Google Drive',
        status: 'error',
        detail: 'Drive is not connected. Open Connectors and connect Drive.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Google Drive is not connected for this user. Tell them to open Dashboard → Connectors and connect Google Drive, then retry.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const draft = await this.composeGoogleDocDraft(input);
    const executed = await this.googleTools.execute(
      'google_drive_create',
      {
        name: draft.title,
        content: draft.content,
        mimeType: 'application/vnd.google-apps.document',
        confirm: true,
      },
      input.organizationId,
      input.userId,
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
      },
    );

    return {
      ...result,
      context: [result.context, executed.text].filter(Boolean).join('\n\n'),
      events: [...result.events, ...executed.events],
      hadResults: result.hadResults || executed.hadResults,
    };
  }

  private async ensureGoogleDriveDelete(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
      recentMessages?: Array<{ role: string; content: string }>;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
  ) {
    const recentForDelete = (input.recentMessages ?? [])
      .map((m) => m.content)
      .join('\n');
    if (isGithubRepoDeleteTurn(input.query, recentForDelete)) return result;
    if (!isGoogleDriveDeleteIntent(input.query, recentForDelete)) return result;
    if (/Deleted Drive file/i.test(result.context)) return result;

    if (!connectedPlugins.includes(ConnectorProvider.GOOGLE_DRIVE)) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Google Drive',
        status: 'error',
        detail: 'Drive is not connected. Open Connectors and connect Drive.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Google Drive is not connected. Tell the user to connect Drive in Connectors, then retry delete.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const fileId = await this.resolveDriveFileIdForDelete(input);
    if (!fileId) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Google Drive',
        status: 'error',
        detail: 'Could not identify which Drive file to delete.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Could not identify which Google Drive file to delete. Ask the user for the file name or open link, then delete.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const executed = await this.googleTools.execute(
      'google_drive_delete',
      { fileId, confirm: true },
      input.organizationId,
      input.userId,
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
      },
    );

    return {
      ...result,
      context: [result.context, executed.text].filter(Boolean).join('\n\n'),
      events: [...result.events, ...executed.events],
      hadResults: result.hadResults || executed.hadResults,
    };
  }

  private async ensureGoogleDriveUpdate(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
      provider: AiProvider;
      apiKey: string;
      model: string;
      baseUrl?: string | null;
      signal?: AbortSignal;
      recentMessages?: Array<{ role: string; content: string }>;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
  ) {
    if (!isGoogleDriveUpdateIntent(input.query)) return result;
    if (/Updated Drive file successfully/i.test(result.context)) return result;
    if (!connectedPlugins.includes(ConnectorProvider.GOOGLE_DRIVE)) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Google Drive',
        status: 'error',
        detail: 'Drive is not connected. Open Connectors and connect Drive.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Google Drive is not connected. Tell the user to connect Drive before editing.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const fileId = await this.resolveDriveFileIdForDelete(input);
    if (!fileId) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Google Drive',
        status: 'error',
        detail: 'Could not identify which Drive file to update.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Could not identify which Google Drive file to update. Ask for the file name or link.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const draft = await this.composeGoogleDocDraft(input);
    const executed = await this.googleTools.execute(
      'google_drive_update',
      { fileId, content: draft.content, confirm: true },
      input.organizationId,
      input.userId,
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
      },
    );
    return {
      ...result,
      context: [
        result.context,
        executed.text.includes('Updated Drive file')
          ? `Updated Drive file successfully.\n${executed.text}`
          : executed.text,
      ]
        .filter(Boolean)
        .join('\n\n'),
      events: [...result.events, ...executed.events],
      hadResults: result.hadResults || executed.hadResults,
    };
  }

  private async ensureGmailSend(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
      provider: AiProvider;
      apiKey: string;
      model: string;
      baseUrl?: string | null;
      signal?: AbortSignal;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
  ) {
    if (!isGmailSendIntent(input.query)) return result;
    if (/Email sent successfully/i.test(result.context)) return result;

    if (!connectedPlugins.includes(ConnectorProvider.GOOGLE_GMAIL)) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Gmail',
        status: 'error',
        detail: 'Gmail is not connected. Open Connectors and connect Gmail.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Gmail is not connected. Tell the user to connect Gmail in Connectors, then retry.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const draft = await this.composeEmailDraft(input);
    if (!draft.to) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Gmail',
        status: 'error',
        detail: 'Missing recipient email address.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Could not find a recipient email address. Ask the user who to send to (full email), then send.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    // Prefer draft when the user asked to draft/compose without clearly saying send.
    const prefersDraft =
      /\bdraft\b/i.test(input.query) && !/\bsend\b/i.test(input.query);
    const executed = await this.googleTools.execute(
      prefersDraft ? 'gmail_draft' : 'gmail_send',
      {
        to: draft.to,
        subject: draft.subject,
        body: draft.body,
        confirm: true,
      },
      input.organizationId,
      input.userId,
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
      },
    );
    return {
      ...result,
      context: [result.context, executed.text].filter(Boolean).join('\n\n'),
      events: [...result.events, ...executed.events],
      hadResults: result.hadResults || executed.hadResults,
    };
  }

  private async ensureGmailTrash(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
      recentMessages?: Array<{ role: string; content: string }>;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
  ) {
    if (!isGmailTrashIntent(input.query)) return result;
    if (/Gmail message moved to Trash successfully/i.test(result.context)) {
      return result;
    }
    if (!connectedPlugins.includes(ConnectorProvider.GOOGLE_GMAIL)) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Gmail',
        status: 'error',
        detail: 'Gmail is not connected. Open Connectors and connect Gmail.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Gmail is not connected. Tell the user to connect Gmail, then retry.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const messageId = this.resolveGmailMessageId(input);
    if (!messageId) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Gmail',
        status: 'error',
        detail: 'Could not identify which email to trash.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Could not identify which Gmail message to trash. Ask the user which message (or search first), then trash.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const executed = await this.googleTools.execute(
      'gmail_modify',
      { messageId, action: 'trash', confirm: true },
      input.organizationId,
      input.userId,
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
      },
    );
    return {
      ...result,
      context: [result.context, executed.text].filter(Boolean).join('\n\n'),
      events: [...result.events, ...executed.events],
      hadResults: result.hadResults || executed.hadResults,
    };
  }

  private async ensureCalendarCreate(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
      provider: AiProvider;
      apiKey: string;
      model: string;
      baseUrl?: string | null;
      signal?: AbortSignal;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
  ) {
    if (!isGoogleCalendarCreateIntent(input.query)) return result;
    if (/Created calendar event successfully/i.test(result.context)) {
      return result;
    }
    if (!connectedPlugins.includes(ConnectorProvider.GOOGLE_CALENDAR)) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Google Calendar',
        status: 'error',
        detail:
          'Calendar is not connected. Open Connectors and connect Calendar.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Google Calendar is not connected. Tell the user to connect Calendar in Connectors, then retry.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const draft = await this.composeCalendarEvent(input);
    if (!draft.summary || !draft.start || !draft.end) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Google Calendar',
        status: 'error',
        detail: 'Could not parse event time or title.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Could not parse a clear event title and start/end time. Ask the user for those details, then create the event.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const executed = await this.googleTools.execute(
      'google_calendar_create',
      { ...draft, confirm: true },
      input.organizationId,
      input.userId,
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
      },
    );
    return {
      ...result,
      context: [result.context, executed.text].filter(Boolean).join('\n\n'),
      events: [...result.events, ...executed.events],
      hadResults: result.hadResults || executed.hadResults,
    };
  }

  private async ensureCalendarDelete(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
      recentMessages?: Array<{ role: string; content: string }>;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
  ) {
    if (!isGoogleCalendarDeleteIntent(input.query)) return result;
    if (/Deleted calendar event successfully/i.test(result.context)) {
      return result;
    }
    if (!connectedPlugins.includes(ConnectorProvider.GOOGLE_CALENDAR)) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Google Calendar',
        status: 'error',
        detail:
          'Calendar is not connected. Open Connectors and connect Calendar.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Google Calendar is not connected. Tell the user to connect Calendar, then retry.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const eventId = await this.resolveCalendarEventId(input);
    if (!eventId) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'Google Calendar',
        status: 'error',
        detail: 'Could not identify which calendar event to delete.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'Could not identify which calendar event to cancel. Ask the user for the event name/time, list upcoming events, then delete.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const executed = await this.googleTools.execute(
      'google_calendar_delete',
      { eventId, confirm: true },
      input.organizationId,
      input.userId,
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
      },
    );
    return {
      ...result,
      context: [result.context, executed.text].filter(Boolean).join('\n\n'),
      events: [...result.events, ...executed.events],
      hadResults: result.hadResults || executed.hadResults,
    };
  }

  private resolveGmailMessageId(input: {
    query: string;
    recentMessages?: Array<{ role: string; content: string }>;
  }): string | null {
    const haystack = [
      input.query,
      ...(input.recentMessages ?? []).map((message) => message.content),
    ].join('\n');
    const fromMap = [...haystack.matchAll(/=>\s*([a-zA-Z0-9]+)/g)];
    if (fromMap.length > 0) return fromMap[fromMap.length - 1]?.[1] ?? null;
    const matches = [...haystack.matchAll(/^- \[([a-zA-Z0-9]+)\] /gm)];
    if (matches.length > 0) {
      return matches[matches.length - 1]?.[1] ?? null;
    }
    const idLine = [
      ...haystack.matchAll(/\b(?:messageId|id)\s*[:=]\s*([a-zA-Z0-9]+)/gi),
    ];
    return idLine.at(-1)?.[1] ?? null;
  }

  private async resolveCalendarEventId(input: {
    organizationId: string;
    userId: string;
    conversationId?: string;
    turnId?: string;
    query: string;
    recentMessages?: Array<{ role: string; content: string }>;
  }): Promise<string | null> {
    const haystack = [
      input.query,
      ...(input.recentMessages ?? []).map((message) => message.content),
    ].join('\n');
    const fromMap = [...haystack.matchAll(/=>\s*([a-zA-Z0-9_-]+)/g)];
    if (fromMap.length > 0) return fromMap[fromMap.length - 1]?.[1] ?? null;
    const fromList = [...haystack.matchAll(/^- \[([a-zA-Z0-9_-]+)\] /gm)];
    if (fromList.length > 0) {
      return fromList[fromList.length - 1]?.[1] ?? null;
    }
    const idLine = [
      ...haystack.matchAll(/\b(?:eventId|id)\s*[:=]\s*([a-zA-Z0-9_-]+)/gi),
    ];
    if (idLine.length > 0) return idLine.at(-1)?.[1] ?? null;

    // Last resort: list upcoming and match by title fragment in the id map.
    const listed = await this.googleTools.execute(
      'google_calendar_list',
      {},
      input.organizationId,
      input.userId,
      {
        conversationId: input.conversationId,
        turnId: input.turnId,
      },
    );
    const titleHint =
      input.query
        .match(
          /\b(?:cancel|delete|remove)\s+(?:my\s+)?(?:the\s+)?(.+?)(?:\s+meeting|\s+event|\s+appointment|$)/i,
        )?.[1]
        ?.trim()
        .toLowerCase() ?? '';
    if (!titleHint || titleHint.length < 3) return null;
    const mapHit = listed.text
      .split('\n')
      .find(
        (line) =>
          line.includes('=>') && line.toLowerCase().includes(titleHint),
      );
    return mapHit?.match(/=>\s*([a-zA-Z0-9_-]+)/)?.[1] ?? null;
  }

  private async composeEmailDraft(input: {
    query: string;
    provider: AiProvider;
    apiKey: string;
    model: string;
    baseUrl?: string | null;
    signal?: AbortSignal;
  }) {
    const to = extractEmailAddress(input.query);
    try {
      const completion = await this.aiProvider.createChatCompletion(
        input.provider,
        input.apiKey,
        input.model,
        [
          {
            role: 'system',
            content:
              'Draft an email for the user request. Reply with ONLY JSON: {"to":"email@x.com","subject":"...","body":"..."}. Use the recipient from the user message when present. Plain text body only.',
          },
          { role: 'user', content: input.query },
        ],
        input.baseUrl,
      );
      const raw = (completion.content || '').trim();
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as {
          to?: string;
          subject?: string;
          body?: string;
        };
        return {
          to: (parsed.to || to || '').trim(),
          subject: (parsed.subject || 'Hello').slice(0, 200),
          body: (parsed.body || input.query).slice(0, 20_000),
        };
      }
    } catch {
      // fall through
    }
    return {
      to: to || '',
      subject: 'Hello',
      body: input.query.slice(0, 20_000),
    };
  }

  private async composeCalendarEvent(input: {
    query: string;
    provider: AiProvider;
    apiKey: string;
    model: string;
    baseUrl?: string | null;
    signal?: AbortSignal;
  }) {
    const nowIso = new Date().toISOString();
    try {
      const completion = await this.aiProvider.createChatCompletion(
        input.provider,
        input.apiKey,
        input.model,
        [
          {
            role: 'system',
            content: `Create a calendar event from the user request. Reply with ONLY JSON: {"summary":"...","start":"ISO-8601","end":"ISO-8601","description":"","location":"","attendees":"a@b.com,c@d.com"}. Current time is ${nowIso}. Prefer explicit times; default duration 30 minutes if end missing.`,
          },
          { role: 'user', content: input.query },
        ],
        input.baseUrl,
      );
      const raw = (completion.content || '').trim();
      const jsonMatch = raw.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]) as {
          summary?: string;
          start?: string;
          end?: string;
          description?: string;
          location?: string;
          attendees?: string;
        };
        return {
          summary: (parsed.summary || '').slice(0, 200),
          start: parsed.start || '',
          end: parsed.end || '',
          description: parsed.description || undefined,
          location: parsed.location || undefined,
          attendees: parsed.attendees || undefined,
        };
      }
    } catch {
      // fall through
    }
    return { summary: '', start: '', end: '' };
  }

  private async resolveDriveFileIdForDelete(input: {
    organizationId: string;
    userId: string;
    query: string;
    recentMessages?: Array<{ role: string; content: string }>;
  }): Promise<string | null> {
    const haystack = [
      input.query,
      ...(input.recentMessages ?? []).map((message) => message.content),
    ].join('\n');

    const fromDocsUrl = [
      ...haystack.matchAll(
        /docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]+)/gi,
      ),
    ];
    if (fromDocsUrl.length > 0) {
      return fromDocsUrl[fromDocsUrl.length - 1]?.[1] ?? null;
    }

    const fromDriveFile = [
      ...haystack.matchAll(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/gi),
    ];
    if (fromDriveFile.length > 0) {
      return fromDriveFile[fromDriveFile.length - 1]?.[1] ?? null;
    }

    const fromIdLine = [
      ...haystack.matchAll(
        /(?:^|\n)\s*(?:id|fileId)\s*[:=]\s*`?([a-zA-Z0-9_-]{10,})`?/gi,
      ),
    ];
    if (fromIdLine.length > 0) {
      return fromIdLine[fromIdLine.length - 1]?.[1] ?? null;
    }

    const fromMap = [
      ...haystack.matchAll(/(?:=>|→)\s*([a-zA-Z0-9_-]{20,})/g),
    ];
    if (fromMap.length > 0) {
      return fromMap[fromMap.length - 1]?.[1] ?? null;
    }

    const titled =
      extractDriveTitle(input.query) ||
      [...haystack.matchAll(/Created the Google Doc\s+"([^"]+)"/gi)].at(
        -1,
      )?.[1] ||
      [...haystack.matchAll(/Title:\s*(.+?)(?:\n|Link:|$)/gi)].at(-1)?.[1]
        ?.trim() ||
      null;

    if (titled) {
      const byName = await this.findDriveFileIdByName(
        input.organizationId,
        input.userId,
        titled,
      );
      if (byName) return byName;
    }

    const createdIds = [
      ...haystack.matchAll(
        /Created Google Drive document successfully[\s\S]{0,400}?(?:id:\s*|document\/d\/)([a-zA-Z0-9_-]+)/gi,
      ),
    ];
    if (createdIds.length > 0) {
      return createdIds[createdIds.length - 1]?.[1] ?? null;
    }

    return null;
  }

  private async findDriveFileIdByName(
    organizationId: string,
    userId: string,
    title: string,
  ): Promise<string | null> {
    try {
      return await this.googleTools.findFileIdByName(
        organizationId,
        userId,
        title,
      );
    } catch {
      return null;
    }
  }

  private async composeGoogleDocDraft(input: {
    query: string;
    provider: AiProvider;
    apiKey: string;
    model: string;
    baseUrl?: string | null;
    signal?: AbortSignal;
  }) {
    const quoted = extractDriveTitle(input.query);

    try {
      const completion = await this.aiProvider.createChatCompletion(
        input.provider,
        input.apiKey,
        input.model,
        [
          {
            role: 'system',
            content:
              'Write the body of a Google Doc for the user request. Reply with ONLY the document body as plain text (short headings and bullets ok). Do not wrap in JSON or markdown fences. Do not say you cannot create the doc.',
          },
          { role: 'user', content: input.query },
        ],
        input.baseUrl,
      );
      const content = (completion.content || '').trim();
      if (content.length > 40) {
        return {
          title: (quoted || 'Untitled document').slice(0, 120),
          content: content.slice(0, 50_000),
        };
      }
    } catch {
      // Fall through to template draft.
    }

    const title = (quoted || 'Untitled document').slice(0, 120);
    return {
      title,
      content: [
        title,
        '',
        'Using the connected Google Drive tool in chat, I can:',
        '',
        '- Search and list files and folders in your Drive',
        '- Open and read supported files (including Google Docs/Sheets exports)',
        '- Summarize documents and answer questions about their contents',
        '- Create new Google Docs with content you request',
        '- Update or delete files when you explicitly ask',
        '- Share links so you can open items in Drive',
        '',
        'Access is live through your personal Google connection — files are not mirrored into the workspace library.',
      ].join('\n'),
    };
  }

  /** If the model skipped Google tools but the question clearly needs them, run them. */
  private async ensureGoogleToolsRan(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
  ) {
    const planned = googleToolsForQuery(input.query, connectedPlugins);
    if (planned.length === 0) return result;

    const already = new Set(
      result.events
        .filter((event) => event.type === 'tool')
        .map((event) => event.title),
    );
    const missing = planned.filter((tool) => {
      if (tool.name.startsWith('google_drive_')) return !already.has('Google Drive');
      if (tool.name.startsWith('gmail_')) return !already.has('Gmail');
      if (tool.name.startsWith('google_calendar_')) {
        return !already.has('Google Calendar');
      }
      return true;
    });
    if (missing.length === 0) return result;

    const parts = [result.context].filter(Boolean);
    const events = [...result.events];
    let hadResults = result.hadResults;
    for (const tool of missing) {
      const executed = await this.googleTools.execute(
        tool.name,
        tool.args,
        input.organizationId,
        input.userId,
        {
          conversationId: input.conversationId,
          turnId: input.turnId,
        },
      );
      events.push(...executed.events);
      if (executed.text) parts.push(executed.text);
      hadResults = hadResults || executed.hadResults;
    }
    return {
      ...result,
      context: parts.join('\n\n'),
      events,
      hadResults,
    };
  }

  /**
   * Force GitHub create/file writes when the model skips tools (same pattern as
   * Google Drive create). Also used when the native tool loop is skipped for
   * deterministic mutations.
   */
  private async ensureGithubMutations(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
      recentMessages?: Array<{ role: string; content: string }>;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
    githubAllowedTools: ReadonlySet<string> = new Set(),
  ) {
    const recentForMutation = (input.recentMessages ?? [])
      .map((m) => m.content)
      .join('\n');
    if (
      !isGithubDeterministicMutationIntent(input.query) &&
      !isGithubPrLandTurn(input.query, recentForMutation) &&
      !isGithubRepoDeleteTurn(input.query, recentForMutation)
    ) {
      return result;
    }

    if (!connectedPlugins.includes(ConnectorProvider.GITHUB)) {
      const event: ChatStreamEvent = {
        type: 'tool',
        title: 'GitHub',
        status: 'error',
        detail: 'GitHub is not connected. Open Connectors and connect GitHub.',
      };
      return {
        ...result,
        events: [...result.events, event],
        context: [
          result.context,
          'GitHub is not connected for this user. Tell them to open Dashboard → Connectors and connect GitHub, then retry.',
        ]
          .filter(Boolean)
          .join('\n\n'),
        hadResults: true,
      };
    }

    const parts = [result.context].filter(Boolean);
    const events = [...result.events];
    let hadResults = result.hadResults;
    let contextBlob = parts.join('\n\n');

    const runGithub = async (
      name: BuiltinAgentToolName,
      args: Record<string, unknown>,
    ) => {
      const executed = await this.githubTools.execute(
        name,
        args,
        input.organizationId,
        input.userId,
        {
          conversationId: input.conversationId,
          turnId: input.turnId,
        },
      );
      events.push(...executed.events);
      if (executed.text) {
        parts.push(executed.text);
        contextBlob = parts.join('\n\n');
      }
      hadResults = hadResults || executed.hadResults;
      return executed;
    };

    const recentText = (input.recentMessages ?? [])
      .map((m) => m.content)
      .join('\n');
    const corpus = [input.query, recentText].filter(Boolean).join('\n');

    if (
      isGithubRepoCreateIntent(input.query) &&
      !/Repository created\./i.test(contextBlob)
    ) {
      if (!githubAllowedTools.has('github_repo_create')) {
        parts.push(
          `GitHub App permission gap: repository creation is not granted. ${githubPermissionDeniedMessage('github_repo_create')} Do not claim the repository was created.`,
        );
        hadResults = true;
      } else {
        const name =
          extractGithubCreateRepoName(input.query) ||
          `contextual-smoke-${Date.now().toString(36)}`;
        const description =
          extractGithubCreateRepoDescription(input.query) || undefined;
        const isPrivate = extractGithubCreateRepoPrivate(input.query);
        await runGithub('github_repo_create', {
          name,
          description,
          private: isPrivate ? 'true' : 'false',
        });
      }
    }

    if (isGithubFileWriteIntent(input.query)) {
      if (!githubAllowedTools.has('github_file_upsert')) {
        parts.push(
          `GitHub App permission gap: file writes are not granted. ${githubPermissionDeniedMessage('github_file_upsert')} Do not claim files were committed.`,
        );
        hadResults = true;
      } else {
      const specs = extractGithubFileUpsertSpecs(input.query);
      const listed = parseGithubFullNamesFromContext(contextBlob)[0];
      let ownerRepo: { owner: string; repo: string } | null =
        extractGithubOwnerRepo(corpus) ??
        (listed ? { owner: listed.owner, repo: listed.repo } : null);

      if (!ownerRepo) {
        const fromCreate = contextBlob.match(
          /"fullName"\s*:\s*"([a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+)"/,
        );
        if (fromCreate?.[1]) {
          const [owner, repo] = fromCreate[1].split('/');
          if (owner && repo) {
            ownerRepo = { owner, repo };
          }
        }
      }

      if (ownerRepo && specs.length) {
        const message = extractGithubCommitMessage(input.query);
        const alreadyWrote = /File written successfully/i.test(contextBlob);
        if (!alreadyWrote || specs.length > 0) {
          for (const spec of specs) {
            const pathEsc = spec.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (
              new RegExp(
                `File written successfully[\\s\\S]{0,200}${pathEsc}`,
                'i',
              ).test(contextBlob)
            ) {
              continue;
            }
            await runGithub('github_file_upsert', {
              owner: ownerRepo.owner,
              repo: ownerRepo.repo,
              path: spec.path,
              content: spec.content,
              message,
            });
          }
        }

        // Verify root listing after writes (not deep package.json probe).
        if (
          !new RegExp(
            `GitHub results \\(live\\)\\s*[—–-]\\s*${ownerRepo.owner}/${ownerRepo.repo}\\s+root files`,
            'i',
          ).test(contextBlob)
        ) {
          await runGithub('github_file_list', {
            owner: ownerRepo.owner,
            repo: ownerRepo.repo,
            path: '',
          });
        }
      } else if (specs.length && !ownerRepo) {
        parts.push(
          'GitHub file writes were requested but owner/repo could not be resolved yet (create may be awaiting approval or failed). Do not invent a repo URL.',
        );
      }
      }
    }

    if (
      isGithubRepoDeleteTurn(input.query, recentText) &&
      !/Repository deleted|deleted successfully|Awaiting your approval/i.test(
        contextBlob,
      )
    ) {
      if (!githubAllowedTools.has('github_repo_delete')) {
        parts.push(
          `GitHub App permission gap: repository deletion is not granted. ${githubPermissionDeniedMessage('github_repo_delete')} Do not claim the repository was deleted, and do not tell the user to use Settings → Danger Zone as if the tool ran.`,
        );
        hadResults = true;
      } else {
      const deleteContext = [contextBlob, corpus].filter(Boolean).join('\n');
      let target: { owner: string; repo: string } | null =
        extractGithubOwnerRepo(input.query) ||
        extractGithubOwnerRepo(recentText) ||
        extractGithubOwnerRepo(corpus);

      const bareName =
        extractGithubDeleteRepoName(input.query) ||
        extractGithubRepoNameFromContext(input.query) ||
        extractGithubRepoNameFromContext(recentText) ||
        extractGithubDeleteRepoName(corpus);

      if (!target && bareName) {
        target = resolveGithubRepoByName(bareName, deleteContext);
      }
      if (!target) {
        const listed = parseGithubFullNamesFromContext(deleteContext);
        const mentioned = listed.filter((item) => {
          const haystack = corpus.toLowerCase();
          return (
            haystack.includes(item.fullName.toLowerCase()) ||
            new RegExp(`\\b${item.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(
              corpus,
            )
          );
        });
        if (mentioned.length === 1 && mentioned[0]) {
          target = { owner: mentioned[0].owner, repo: mentioned[0].repo };
        } else if (listed.length === 1 && listed[0] && !bareName) {
          target = { owner: listed[0].owner, repo: listed[0].repo };
        }
      }
      if (!target && bareName) {
        // List the connected account's repos (not public search) to resolve
        // bare names like "MytestGithub".
        await runGithub('github_repo_list', { perPage: 100 });
        target = resolveGithubRepoByName(bareName, contextBlob);
        if (!target) {
          // Fall back: same account often owns listed repos — try owner/bareName.
          const listed = parseGithubFullNamesFromContext(contextBlob);
          const owners = [...new Set(listed.map((item) => item.owner))];
          if (owners.length === 1 && owners[0]) {
            target = { owner: owners[0], repo: bareName };
          } else if (owners.length > 1) {
            const personal = owners.find((owner) =>
              listed.some(
                (item) =>
                  item.owner === owner &&
                  item.repo.toLowerCase() !== bareName.toLowerCase(),
              ),
            );
            if (personal) target = { owner: personal, repo: bareName };
            else if (owners[0]) target = { owner: owners[0], repo: bareName };
          }
        }
      }

      if (target) {
        parts.push(
          `GitHub connector: github_repo_delete IS available and was requested for ${target.owner}/${target.repo}. Wait for in-UI approval if pending. NEVER say deletion is unsupported or tell the user to use Settings → Danger Zone.`,
        );
        contextBlob = parts.join('\n\n');
        await runGithub('github_repo_delete', {
          owner: target.owner,
          repo: target.repo,
        });
      } else {
        parts.push(
          bareName
            ? `GitHub connector: github_repo_delete IS supported, but could not resolve repository "${bareName}" on the connected account. Ask the user for the exact owner/repo (e.g. acme/${bareName}). NEVER say deletion is unsupported or tell them to use Settings → Danger Zone.`
            : 'GitHub connector: github_repo_delete IS supported, but the target repo was unclear. Ask for owner/repo (e.g. acme/MytestGithub). NEVER say deletion is unsupported.',
        );
        hadResults = true;
      }
      }
    }

    if (isGithubPrLandTurn(input.query, recentText)) {
      const wantsMerge =
        isGithubPrMergeIntent(input.query) ||
        isGithubPrMergeIntent(recentText);
      const wantsCreate =
        isGithubPrCreateIntent(input.query) ||
        isGithubPrCreateIntent(recentText) ||
        wantsMerge;
      let head =
        extractGithubHeadBranch(input.query) ||
        extractGithubHeadBranch(corpus);
      const base =
        extractGithubBaseBranch(input.query) ||
        extractGithubBaseBranch(corpus);
      let pullNumber =
        extractGithubPullNumber(input.query) ||
        extractGithubPullNumber(corpus);
      let target: { owner: string; repo: string } | null =
        extractGithubOwnerRepo(corpus);
      if (
        target &&
        head &&
        `${target.owner}/${target.repo}`.toLowerCase() === head.toLowerCase()
      ) {
        target = null;
      }
      if (!target) {
        const listedHit = parseGithubFullNamesFromContext(
          [contextBlob, corpus].filter(Boolean).join('\n'),
        )[0];
        if (listedHit) {
          target = { owner: listedHit.owner, repo: listedHit.repo };
        }
      }

      if (!target) {
        parts.push(
          'GitHub connector: a pull request was requested, but owner/repo could not be resolved. Ask for the exact owner/repo. Do not claim a pull request was created or that an approval modal is waiting.',
        );
        hadResults = true;
      } else {
        if (githubAllowedTools.has('github_branch_list')) {
          await runGithub('github_branch_list', {
            owner: target.owner,
            repo: target.repo,
          });
          head = resolveGithubHeadBranch(
            head,
            corpus,
            parseGithubBranchNamesFromContext(contextBlob),
          );
        }

        if (wantsCreate && !head && !pullNumber) {
          const listed = parseGithubBranchNamesFromContext(contextBlob);
          parts.push(
            listed.length
              ? `GitHub connector: could not resolve the head branch for ${target.owner}/${target.repo}. Available branches: ${listed.join(', ')}. Ask for the branch name. Do not claim a pull request was created or that an approval modal is waiting.`
              : `GitHub connector: could not resolve the head branch for ${target.owner}/${target.repo}. Ask for the branch name. Do not claim a pull request was created or that an approval modal is waiting.`,
          );
          hadResults = true;
        } else if (
          !pullNumber &&
          head &&
          githubAllowedTools.has('github_pr_list')
        ) {
          await runGithub('github_pr_list', {
            owner: target.owner,
            repo: target.repo,
            state: 'open',
          });
          pullNumber = findGithubOpenPrNumber(contextBlob, head, base);
        }

        if (!pullNumber && wantsCreate && head) {
          if (!githubAllowedTools.has('github_pr_create')) {
            parts.push(
              `GitHub App permission gap: pull request creation is not granted. ${githubPermissionDeniedMessage('github_pr_create')} Do not claim the pull request was created.`,
            );
            hadResults = true;
          } else {
            const created = await runGithub('github_pr_create', {
              owner: target.owner,
              repo: target.repo,
              title: `Merge ${head} into ${base}`,
              head,
              base,
              body: `Land ${head} on ${base} via Contextual.`,
              thenMerge: wantsMerge,
            });
            if (/Awaiting (your|user) approval/i.test(created.text)) {
              parts.push(
                'GitHub connector: pull request creation is waiting for in-UI approval. Do not claim the PR exists yet. After the user approves, merge still needs a separate approval if they asked to land the branch.',
              );
              hadResults = true;
            } else {
              pullNumber = extractGithubPullNumberFromToolText(
                created.text || contextBlob,
              );
              if (!pullNumber && githubAllowedTools.has('github_pr_list')) {
                await runGithub('github_pr_list', {
                  owner: target.owner,
                  repo: target.repo,
                  state: 'open',
                });
                pullNumber = head
                  ? findGithubOpenPrNumber(contextBlob, head, base)
                  : null;
              }
            }
          }
        }

        if (
          wantsMerge &&
          pullNumber &&
          !/Awaiting (your|user) approval/i.test(contextBlob) &&
          !/Pull request merge result/i.test(contextBlob)
        ) {
          if (!githubAllowedTools.has('github_pr_merge')) {
            parts.push(
              `GitHub App permission gap: pull request merge is not granted. ${githubPermissionDeniedMessage('github_pr_merge')} Do not claim the pull request was merged.`,
            );
            hadResults = true;
          } else {
            parts.push(
              `GitHub connector: github_pr_merge IS available for ${target.owner}/${target.repo}#${pullNumber}. Wait for in-UI approval if pending. NEVER say merge is unsupported.`,
            );
            contextBlob = parts.join('\n\n');
            await runGithub('github_pr_merge', {
              owner: target.owner,
              repo: target.repo,
              pullNumber: String(pullNumber),
              mergeMethod: 'merge',
            });
          }
        }
      }
    }

    return {
      ...result,
      context: parts.join('\n\n'),
      events,
      hadResults,
    };
  }

  /**
   * ChatGPT-style GitHub ensure: if the model stopped after listing (or skipped
   * tools), list when needed then deep-inspect named/sample repos (get + root
   * listing + key files) before the answer phase.
   */
  private async ensureGithubToolsRan(
    input: {
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      query: string;
      recentMessages?: Array<{ role: string; content: string }>;
    },
    connectedPlugins: ConnectorProvider[],
    result: {
      context: string;
      events: ChatStreamEvent[];
      webSearchActive: boolean;
      hadResults: boolean;
    },
    githubAllowedTools: ReadonlySet<string> = new Set(),
  ) {
    if (!connectedPlugins.includes(ConnectorProvider.GITHUB)) return result;
    const recentText = (input.recentMessages ?? [])
      .map((m) => m.content)
      .join('\n');
    // Never deep-read during create/write/delete — that caused notes/smoke.json 404s.
    if (
      isGithubDeterministicMutationIntent(input.query) ||
      isGithubPrLandTurn(input.query, recentText) ||
      isGithubRepoDeleteTurn(input.query, recentText)
    ) {
      return result;
    }

    const corpus = [input.query, recentText].filter(Boolean).join('\n');
    const needsList =
      isGithubRepoListIntent(input.query) ||
      isGithubDeterministicReadIntent(input.query) ||
      isGithubRepoInspectIntent(corpus);
    // Deep inspect only when the user wants structure/complexity/a named repo —
    // not for a plain "list my repos".
    const needsDeep = isGithubRepoInspectIntent(corpus);

    if (!needsList && !needsDeep) return result;

    const parts = [result.context].filter(Boolean);
    const events = [...result.events];
    let hadResults = result.hadResults;
    let contextBlob = parts.join('\n\n');

    const runGithub = async (
      name: BuiltinAgentToolName,
      args: Record<string, unknown>,
    ) => {
      const executed = await this.githubTools.execute(
        name,
        args,
        input.organizationId,
        input.userId,
        {
          conversationId: input.conversationId,
          turnId: input.turnId,
        },
      );
      events.push(...executed.events);
      if (executed.text) {
        parts.push(executed.text);
        contextBlob = parts.join('\n\n');
      }
      hadResults = hadResults || executed.hadResults;
      return executed;
    };

    const hasList = /GitHub results \(live\).*repositor/i.test(contextBlob);
    if (needsList && !hasList) {
      if (!githubAllowedTools.has('github_repo_list')) {
        parts.push(
          `GitHub App permission gap: listing repositories is not granted. ${githubPermissionDeniedMessage('github_repo_list')}`,
        );
        hadResults = true;
      } else {
        await runGithub('github_repo_list', {});
      }
    }

    if (!needsDeep) {
      return {
        ...result,
        context: parts.join('\n\n'),
        events,
        hadResults,
      };
    }

    const targets = resolveGithubInspectTargets(
      input.query,
      contextBlob,
      recentText,
      3,
    );

    for (const target of targets) {
      if (hasGithubDeepContext(contextBlob, target.owner, target.repo)) {
        continue;
      }

      if (githubAllowedTools.has('github_repo_get')) {
        await runGithub('github_repo_get', {
          owner: target.owner,
          repo: target.repo,
        });
      }
      const listing = githubAllowedTools.has('github_file_list')
        ? await runGithub('github_file_list', {
            owner: target.owner,
            repo: target.repo,
            path: '',
          })
        : { text: '', events: [], hadResults: false };

      const listedPaths = new Set(
        (listing.text.match(/(?:^|\n)-\s+(?:file|dir):\s+(\S+)/gi) ?? [])
          .map((line) => line.replace(/^[\s\S]*?:\s+/, '').trim().toLowerCase()),
      );
      // Also accept bare filenames from older formatting.
      for (const line of listing.text.split('\n')) {
        const m = line.match(/^(?:-\s+)?(?:file|dir):\s*(.+)$/i);
        if (m?.[1]) listedPaths.add(m[1].trim().toLowerCase());
        const bare = line.match(/^-\s+(.+)$/);
        if (bare?.[1] && !bare[1].includes(' ')) {
          listedPaths.add(bare[1].trim().toLowerCase());
        }
      }

      const toRead: string[] = [];
      for (const candidate of GITHUB_KEY_FILE_CANDIDATES) {
        const lower = candidate.toLowerCase();
        if (
          listedPaths.has(lower) ||
          [...listedPaths].some(
            (p) => p === lower || p.endsWith(`/${lower}`),
          )
        ) {
          const match =
            [...listedPaths].find(
              (p) => p === lower || p.endsWith(`/${lower}`),
            ) ?? lower;
          // Prefer the path as returned (may include nested name).
          const original = listing.text
            .split('\n')
            .map((l) => {
              const mm = l.match(/(?:file|dir):\s*(\S+)/i);
              return mm?.[1];
            })
            .find((p) => p && p.toLowerCase() === match);
          toRead.push(original ?? candidate);
        }
      }

      // Always try README / package.json even if listing failed (public defaults).
      if (!toRead.length) {
        toRead.push('README.md', 'package.json');
      }

      const uniqueReads = [...new Set(toRead)].slice(0, 6);
      if (githubAllowedTools.has('github_file_get')) {
        for (const path of uniqueReads) {
          try {
            await runGithub('github_file_get', {
              owner: target.owner,
              repo: target.repo,
              path,
            });
          } catch {
            // Missing optional files are fine.
          }
        }
      }
    }

    return {
      ...result,
      context: parts.join('\n\n'),
      events,
      hadResults,
    };
  }

  private async runToolLoop(
    input: {
      query: string;
      organizationId: string;
      userId: string;
      conversationId?: string;
      turnId?: string;
      webSearch: boolean;
      folderFileIds?: string[];
      provider: AiProvider;
      apiKey: string;
      model: string;
      baseUrl?: string | null;
      signal?: AbortSignal;
      recentMessages?: Array<{ role: string; content: string }>;
    },
    tools: AgentToolDefinition[],
    mcpBindings: Map<string, McpToolBinding>,
    seedEvents: ChatStreamEvent[],
    connectedPlugins: ConnectorProvider[] = [],
    githubAllowedTools: ReadonlySet<string> = new Set(),
  ) {
    const events = [...seedEvents];
    const parts: string[] = [];
    let hadResults = false;
    const recentText = (input.recentMessages ?? [])
      .map((m) => m.content)
      .join('\n');
    const mcpSummary =
      tools.filter((tool) => String(tool.name).startsWith('mcp_')).length > 0
        ? [
            'External MCP tools are available via the native tool-calling API only.',
            'When the user asks what MCP tools/capabilities are available, answer from the tool list without calling search_files.',
            'Prefer MCP tools when the user asks for data those tools provide.',
            'Never print <tool> tags, JSON tool envelopes, or internal tool ids in your reply text.',
          ].join(' ')
        : '';
    const googlePlugins = connectedPlugins.filter(
      (p) =>
        p === ConnectorProvider.GOOGLE_DRIVE ||
        p === ConnectorProvider.GOOGLE_GMAIL ||
        p === ConnectorProvider.GOOGLE_CALENDAR,
    );
    const googleConnected = googlePlugins.length > 0;
    const githubConnected = connectedPlugins.includes(ConnectorProvider.GITHUB);
    const googleNeeded = googleToolsForQuery(
      input.query,
      connectedPlugins,
    ).length;
    const githubNeeded = githubToolsForQuery(
      input.query,
      connectedPlugins,
      recentText,
    ).length;

    const recentForTools = (input.recentMessages ?? [])
      .slice(-6)
      .filter((m) => m.content?.trim())
      .map((m) => ({
        role: (m.role === 'assistant' ? 'assistant' : 'user') as
          | 'assistant'
          | 'user',
        content: m.content.slice(0, 2000),
      }));

    const messages: ChatCompletionMessage[] = [
      {
        role: 'system',
        content: [
          'You are a connector-using agent like ChatGPT with apps connected.',
          'Call tools in multiple rounds until you have enough live data to answer fully. Do not stop after one tool if the user needs detail.',
          'Never ask the user to paste tool output, usernames, or profile URLs when the matching connector is connected.',
          'Never claim a connected tool is unavailable when it is in your tool list.',
          input.webSearch
            ? 'Use web_search and read_url for live or URL-specific facts. You may search again with a better query if the first results are weak.'
            : 'Do not claim to have searched the live web. You may search workspace files.',
          'Use search_files when the question may be answered by uploaded workspace documents.',
          googleConnected
            ? [
                'Google tools are connected for this user (live APIs — not a synced library).',
                'If the user asks about Drive contents, Gmail, or Calendar, call the matching google_drive_*, gmail_*, or google_calendar_* tool before finishing.',
                'Do not reply OK and skip tools when the question is about their Google data.',
                'When the user asks to create a Google Doc/file: call google_drive_create with confirm=true, mimeType application/vnd.google-apps.document, a clear title, and full body text — do not only draft in chat.',
                'When the user asks to delete/trash a Drive file: call google_drive_delete with confirm=true and the file id. Do not tell them to trash it manually.',
                'When the user asks to send email: call gmail_send with confirm=true, to, subject, and body in this turn if the recipient is clear.',
                'When the user asks to schedule a meeting/event: call google_calendar_create with confirm=true and ISO start/end.',
                'When the user asks about inbox/calendar contents: call gmail_search or google_calendar_list before answering.',
                'Chain tools when needed (e.g. list Drive → read a file id → summarize).',
              ].join(' ')
            : 'No Google plugins are connected; do not claim you can open Drive, Gmail, or Calendar.',
          githubConnected
            ? [
                'GitHub is connected for this user (live API via OAuth — not a pasted profile).',
                'Typical flow for repo analysis: (1) github_repo_list, (2) github_repo_get for the chosen owner/repo, (3) github_file_list with path empty for root, (4) github_file_get for package.json, README.md, and other key files.',
                'When they ask to list/evaluate/rank/compare their repos: call github_repo_list first, then deep-inspect the most relevant 1–3 repos with get + file_list + file_get in this same tool session.',
                'When they name a repo (owner/repo or a name from the list), open that repo with get + files — do not only list.',
                'Do not ask for a username or profile URL. Never tell the user to paste github_repo_list output.',
                'Private repos are included when the connected token allows it.',
                `Only call GitHub tools that are in your tool list this turn: ${
                  [...githubAllowedTools].join(', ') || '(none)'
                }. Do not claim create/delete/write tools that are missing from that list.`,
              ].join(' ')
            : 'GitHub is not connected; do not claim you can list private GitHub repositories.',
          mcpSummary,
          isGoogleDeterministicMutationIntent(
              input.query,
              (input.recentMessages ?? []).map((m) => m.content).join('\n'),
            )
            ? 'The user asked for a Google write/delete action — call the matching google_drive_*, gmail_*, or google_calendar_* tool with confirm=true now.'
            : isGithubRepoInspectIntent(input.query) && githubConnected
              ? 'The user wants GitHub repo analysis — list if needed, then github_repo_get + github_file_list + github_file_get before finishing.'
              : isGithubDeterministicReadIntent(input.query) && githubConnected
                ? 'The user asked about their GitHub repositories — call github_repo_list now, then continue with get/files if they need depth.'
                : googleNeeded
                  ? 'This question needs Google tools — call them now.'
                  : githubNeeded
                    ? 'This question needs GitHub tools — call them now and chain until you have enough detail.'
                    : 'If no tool is needed, reply with a short OK and no tool calls so the main model can answer.',
        ]
          .filter(Boolean)
          .join(' '),
      },
      ...recentForTools,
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
          { ...input, githubAllowedTools },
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
      conversationId?: string;
      turnId?: string;
      folderFileIds?: string[];
      githubAllowedTools?: ReadonlySet<string>;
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
      return this.executeMcpTool(
        mcpBinding,
        args,
        input.organizationId,
        input.userId,
      );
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
    organizationId?: string,
    userId?: string,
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
      if (organizationId && userId && args.__supervisionBypass !== true) {
        const gate = await this.supervision.authorizeOrEnqueue(
          binding.agentName,
          { ...args, __mcpServerId: binding.serverId, __mcpToolName: binding.toolName },
          {
            organizationId,
            userId,
            provider: null,
          },
        );
        if (gate.kind === 'pending') {
          events.push({
            type: 'tool',
            title,
            status: 'done',
            detail: 'Awaiting your approval',
          });
          return {
            events: [...events, ...gate.events],
            text: gate.text,
            hadResults: true,
          };
        }
      }

      const cleanArgs = { ...args };
      delete cleanArgs.__supervisionBypass;
      delete cleanArgs.__mcpServerId;
      delete cleanArgs.__mcpToolName;

      const result = await this.mcpService.executeBoundTool(binding, cleanArgs);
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
      conversationId?: string;
      turnId?: string;
      folderFileIds?: string[];
      githubAllowedTools?: ReadonlySet<string>;
    },
    embeddingKey?: string,
  ): Promise<{
    events: ChatStreamEvent[];
    text: string;
    hadResults: boolean;
  }> {
    const supervision = {
      conversationId: input.conversationId,
      turnId: input.turnId,
    };

    if (
      isGithubToolName(name) &&
      input.githubAllowedTools &&
      !input.githubAllowedTools.has(name)
    ) {
      const text = githubPermissionDeniedMessage(name);
      return {
        events: [
          {
            type: 'tool',
            title: 'GitHub',
            status: 'error',
            detail: text.slice(0, 160),
          },
        ],
        text,
        hadResults: true,
      };
    }

    if (GOOGLE_TOOL_PREFIXES.some((prefix) => name.startsWith(prefix))) {
      return this.googleTools.execute(
        name,
        args,
        input.organizationId,
        input.userId,
        supervision,
      );
    }

    if (isGithubToolName(name)) {
      return this.githubTools.execute(
        name,
        args,
        input.organizationId,
        input.userId,
        supervision,
      );
    }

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
  }) {
    const events: ChatStreamEvent[] = [];
    const parts: string[] = [];
    let hadResults = false;
    const skipLibrary =
      shouldSkipLibrarySearchForGoogle(input.query) ||
      isGithubDeterministicReadIntent(input.query);
    const planned = skipLibrary
      ? []
      : planAgentTools(input.query, input.webSearch);
    const connectedPlugins = await this.connectors.listActiveLivePlugins(
      input.organizationId,
      input.userId,
    );
    const googlePlanned = googleToolsForQuery(input.query, connectedPlugins);
    const githubAllowed = await this.resolveGithubAllowedTools(
      input.organizationId,
      input.userId,
      connectedPlugins,
    );
    const githubPlanned = githubToolsForQuery(
      input.query,
      connectedPlugins,
    ).filter((tool) => githubAllowed.set.has(tool.name as GithubToolName));

    for (const tool of [...githubPlanned, ...googlePlanned, ...planned]) {
      const executed = await this.executeTool(
        tool.name,
        'url' in tool && tool.name === 'read_url'
          ? { url: tool.url }
          : 'args' in tool
            ? tool.args
            : { query: 'query' in tool ? tool.query : input.query },
        { ...input, githubAllowedTools: githubAllowed.set },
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
