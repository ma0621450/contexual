import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { AuthUser } from '../auth/auth.types';
import { GoogleToolsExecutor } from '../chat/google-tools.executor';
import { GithubToolsExecutor } from '../chat/github-tools.executor';
import { isBuiltinAgentTool } from '../chat/chat-tools';
import { McpService } from '../mcp/mcp.service';
import { formatApprovalOutcome } from './approval-outcome';
import { ConnectorSupervisionService } from './connector-supervision.service';
import { extractGithubPullNumberFromToolText } from '../chat/github-intents';
import type { ChatStreamEvent } from '../chat/chat.types';
import { friendlyGithubError } from '../connectors/github-user-error';

/**
 * Runs an approved connector/MCP action exactly once after redeeming the
 * execution token. Used by the approve endpoint so high-risk work never
 * depends on the LLM re-calling the tool.
 */
@Injectable()
export class ConnectorActionRunner {
  constructor(
    private readonly supervision: ConnectorSupervisionService,
    private readonly moduleRef: ModuleRef,
  ) {}

  async approveAndExecute(
    organizationId: string,
    user: AuthUser,
    requestId: string,
  ) {
    const approved = await this.supervision.approve(
      organizationId,
      user,
      requestId,
    );

    const claimed = await this.supervision.beginExecution(
      organizationId,
      user.id,
      requestId,
      approved.executionToken,
      approved.args,
    );

    const request = await this.supervision.getRequestForUser(
      organizationId,
      user.id,
      requestId,
    );

    try {
      const text = await this.dispatch(
        claimed.toolName,
        claimed.args,
        organizationId,
        user.id,
      );
      await this.supervision.markExecuted(
        organizationId,
        user.id,
        requestId,
        text,
      );

      const outcome = formatApprovalOutcome({
        toolName: claimed.toolName,
        title: request.title,
        summary: request.summary,
        resultText: text,
        args: claimed.args,
      });

      const nextApproval = await this.enqueueFollowUpMerge({
        toolName: claimed.toolName,
        args: claimed.args,
        resultText: text,
        organizationId,
        userId: user.id,
        conversationId: request.conversationId,
        connectionId: request.connectionId,
        provider: claimed.provider,
      });

      return {
        requestId,
        status: 'EXECUTED' as const,
        toolName: claimed.toolName,
        resultSummary: text.slice(0, 2000),
        userMessage: nextApproval
          ? `${outcome.userMessage}\n\nApprove merging the pull request to land it on ${String(claimed.args.base ?? 'main')}.`
          : outcome.userMessage,
        toolDetail: outcome.toolDetail,
        conversationId: request.conversationId,
        risk: claimed.risk,
        provider: claimed.provider,
        nextApproval,
      };
    } catch (error) {
      const raw =
        error instanceof Error ? error.message : 'Action execution failed';
      const message = claimed.toolName.startsWith('github_')
        ? friendlyGithubError(raw, claimed.args)
        : raw;
      await this.supervision.markFailed(
        organizationId,
        user.id,
        requestId,
        message,
      );
      return {
        requestId,
        status: 'FAILED' as const,
        toolName: claimed.toolName,
        error: message,
        risk: claimed.risk,
        provider: claimed.provider,
        userMessage: message,
        toolDetail: message.slice(0, 100),
        conversationId: request.conversationId,
      };
    }
  }

  private async dispatch(
    toolName: string,
    args: Record<string, unknown>,
    organizationId: string,
    userId: string,
  ): Promise<string> {
    // Bypass supervision on the inner call — already approved.
    const bypassArgs = { ...args, __supervisionBypass: true };

    if (toolName.startsWith('github_')) {
      const github = this.moduleRef.get(GithubToolsExecutor, { strict: false });
      if (!github) throw new Error('GitHub tools are not available');
      const result = await github.execute(
        toolName as never,
        bypassArgs,
        organizationId,
        userId,
      );
      // Executor catches API errors and returns hadResults:false — treat as failure
      // so the UI never shows a fake "Created …" confirmation.
      if (!result.hadResults) {
        throw new Error(result.text || 'GitHub action failed');
      }
      return result.text;
    }

    if (toolName.startsWith('google_') || toolName.startsWith('gmail_')) {
      const google = this.moduleRef.get(GoogleToolsExecutor, { strict: false });
      if (!google) throw new Error('Google tools are not available');
      if (!isBuiltinAgentTool(toolName)) {
        throw new Error(`Unknown Google tool: ${toolName}`);
      }
      const result = await google.execute(
        toolName,
        bypassArgs,
        organizationId,
        userId,
      );
      if (!result.hadResults) {
        throw new Error(result.text || 'Google action failed');
      }
      return result.text;
    }

    if (toolName.startsWith('mcp_')) {
      const mcp = this.moduleRef.get(McpService, { strict: false });
      if (!mcp) throw new Error('MCP is not available');
      const result = await mcp.executeApprovedAgentTool(
        organizationId,
        toolName,
        bypassArgs,
      );
      return result.text || '(empty MCP result)';
    }

    throw new Error(`No executor for tool: ${toolName}`);
  }

  private async enqueueFollowUpMerge(input: {
    toolName: string;
    args: Record<string, unknown>;
    resultText: string;
    organizationId: string;
    userId: string;
    conversationId: string | null;
    connectionId: string | null;
    provider: string | null;
  }): Promise<Extract<ChatStreamEvent, { type: 'approval_required' }> | null> {
    if (input.toolName !== 'github_pr_create') return null;
    if (input.args.thenMerge !== true && input.args.thenMerge !== 'true') {
      return null;
    }
    const pullNumber = extractGithubPullNumberFromToolText(input.resultText);
    const owner = String(input.args.owner ?? '');
    const repo = String(input.args.repo ?? '');
    if (!pullNumber || !owner || !repo) return null;

    const gate = await this.supervision.authorizeOrEnqueue(
      'github_pr_merge',
      {
        owner,
        repo,
        pullNumber: String(pullNumber),
        mergeMethod: 'merge',
      },
      {
        organizationId: input.organizationId,
        userId: input.userId,
        conversationId: input.conversationId,
        connectionId: input.connectionId,
        provider: (input.provider as never) ?? null,
      },
    );
    if (gate.kind !== 'pending') return null;
    const event = gate.events.find(
      (item): item is Extract<ChatStreamEvent, { type: 'approval_required' }> =>
        item.type === 'approval_required',
    );
    return event ?? null;
  }
}
