import { Injectable } from '@nestjs/common';
import {
  ConnectorActionRisk,
  ConnectorProvider,
} from '@contexual/database';

export type ActionPolicy = {
  risk: ConnectorActionRisk;
  title: string;
  summaryTemplate: string;
  consequences: string;
  /** Arg keys included in idempotency / payload hash (stable order). */
  idempotencyArgKeys: string[];
  provider: ConnectorProvider | null;
};

function policy(
  partial: Omit<ActionPolicy, 'summaryTemplate'> & { summaryTemplate?: string },
): ActionPolicy {
  return {
    summaryTemplate: partial.summaryTemplate ?? partial.title,
    ...partial,
  };
}

/** Canonical risk map for built-in connector tools. Unknown MCP writes fail closed as HIGH_RISK. */
const BUILTIN_POLICIES: Record<string, ActionPolicy> = {
  // Google Drive
  google_drive_search: policy({
    risk: ConnectorActionRisk.READ,
    title: 'Search Google Drive',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['query'],
    provider: ConnectorProvider.GOOGLE_DRIVE,
  }),
  google_drive_read: policy({
    risk: ConnectorActionRisk.READ,
    title: 'Read Drive file',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['fileId'],
    provider: ConnectorProvider.GOOGLE_DRIVE,
  }),
  google_drive_create: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Create Drive file',
    summaryTemplate: 'Create "{{name}}" in Google Drive',
    consequences: 'A new file will be created in your Drive. You can delete it later.',
    idempotencyArgKeys: ['name', 'mimeType', 'content'],
    provider: ConnectorProvider.GOOGLE_DRIVE,
  }),
  google_drive_update: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Update Drive file',
    summaryTemplate: 'Update Drive file {{fileId}}',
    consequences: 'File contents will be overwritten. Prior content may be recoverable via Drive version history.',
    idempotencyArgKeys: ['fileId', 'content'],
    provider: ConnectorProvider.GOOGLE_DRIVE,
  }),
  google_drive_delete: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Delete Drive file',
    summaryTemplate: 'Trash Drive file {{fileId}}',
    consequences: 'The file will be moved to trash. It may be permanently deleted later.',
    idempotencyArgKeys: ['fileId'],
    provider: ConnectorProvider.GOOGLE_DRIVE,
  }),

  // Gmail
  gmail_search: policy({
    risk: ConnectorActionRisk.READ,
    title: 'Search Gmail',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['query'],
    provider: ConnectorProvider.GOOGLE_GMAIL,
  }),
  gmail_read: policy({
    risk: ConnectorActionRisk.READ,
    title: 'Read Gmail message',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['messageId'],
    provider: ConnectorProvider.GOOGLE_GMAIL,
  }),
  gmail_draft: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Create Gmail draft',
    summaryTemplate: 'Draft email to {{to}}',
    consequences: 'A draft will be saved. It will not be sent until you send it.',
    idempotencyArgKeys: ['to', 'subject', 'body'],
    provider: ConnectorProvider.GOOGLE_GMAIL,
  }),
  gmail_send: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Send Gmail message',
    summaryTemplate: 'Send email to {{to}}: {{subject}}',
    consequences: 'The email will be sent immediately and cannot be unsent.',
    idempotencyArgKeys: ['to', 'subject', 'body'],
    provider: ConnectorProvider.GOOGLE_GMAIL,
  }),
  gmail_modify: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Modify Gmail message',
    summaryTemplate: '{{action}} Gmail message {{messageId}}',
    consequences: 'Message labels will change. Trash is treated as high-risk separately.',
    idempotencyArgKeys: ['messageId', 'action'],
    provider: ConnectorProvider.GOOGLE_GMAIL,
  }),

  // Calendar
  google_calendar_list: policy({
    risk: ConnectorActionRisk.READ,
    title: 'List calendar events',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['timeMin', 'timeMax', 'query'],
    provider: ConnectorProvider.GOOGLE_CALENDAR,
  }),
  google_calendar_get: policy({
    risk: ConnectorActionRisk.READ,
    title: 'Get calendar event',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['eventId'],
    provider: ConnectorProvider.GOOGLE_CALENDAR,
  }),
  google_calendar_create: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Create calendar event',
    summaryTemplate: 'Create event "{{summary}}"',
    consequences: 'A new event will be added to your primary calendar.',
    idempotencyArgKeys: ['summary', 'start', 'end'],
    provider: ConnectorProvider.GOOGLE_CALENDAR,
  }),
  google_calendar_update: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Update calendar event',
    summaryTemplate: 'Update event {{eventId}}',
    consequences: 'The event will be modified. Attendees may receive updates.',
    idempotencyArgKeys: ['eventId', 'summary', 'start', 'end'],
    provider: ConnectorProvider.GOOGLE_CALENDAR,
  }),
  google_calendar_delete: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Delete calendar event',
    summaryTemplate: 'Delete event {{eventId}}',
    consequences: 'The event will be removed. Attendees may be notified.',
    idempotencyArgKeys: ['eventId'],
    provider: ConnectorProvider.GOOGLE_CALENDAR,
  }),

  // GitHub reads
  github_repo_list: policy({
    risk: ConnectorActionRisk.READ,
    title: 'List GitHub repositories',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['query'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_repo_get: policy({
    risk: ConnectorActionRisk.READ,
    title: 'Get GitHub repository',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_file_get: policy({
    risk: ConnectorActionRisk.READ,
    title: 'Read GitHub file',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo', 'path', 'ref'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_file_list: policy({
    risk: ConnectorActionRisk.READ,
    title: 'List GitHub directory',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo', 'path', 'ref'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_branch_list: policy({
    risk: ConnectorActionRisk.READ,
    title: 'List GitHub branches',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_commit_list: policy({
    risk: ConnectorActionRisk.READ,
    title: 'List GitHub commits',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo', 'sha'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_pr_list: policy({
    risk: ConnectorActionRisk.READ,
    title: 'List pull requests',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo', 'state'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_pr_get: policy({
    risk: ConnectorActionRisk.READ,
    title: 'Get pull request',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo', 'pullNumber'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_issue_list: policy({
    risk: ConnectorActionRisk.READ,
    title: 'List issues',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo', 'state'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_issue_get: policy({
    risk: ConnectorActionRisk.READ,
    title: 'Get issue',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo', 'issueNumber'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_actions_list_runs: policy({
    risk: ConnectorActionRisk.READ,
    title: 'List workflow runs',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_release_list: policy({
    risk: ConnectorActionRisk.READ,
    title: 'List releases',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_deployment_list: policy({
    risk: ConnectorActionRisk.READ,
    title: 'List deployments',
    consequences: 'No changes will be made.',
    idempotencyArgKeys: ['owner', 'repo'],
    provider: ConnectorProvider.GITHUB,
  }),

  // GitHub low-risk
  github_file_upsert: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Create or update GitHub file',
    summaryTemplate: 'Write {{path}} in {{owner}}/{{repo}}',
    consequences: 'A commit will be created on the target branch. Existing file content will be replaced.',
    idempotencyArgKeys: ['owner', 'repo', 'path', 'branch', 'content', 'message'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_branch_create: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Create GitHub branch',
    summaryTemplate: 'Create branch {{branch}} from {{from}} in {{owner}}/{{repo}}',
    consequences: 'A new branch pointer will be created. No files are deleted.',
    idempotencyArgKeys: ['owner', 'repo', 'branch', 'from'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_pr_create: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Create pull request',
    summaryTemplate: 'Open PR {{title}} in {{owner}}/{{repo}}',
    consequences: 'A pull request will be opened. It will not be merged automatically.',
    idempotencyArgKeys: ['owner', 'repo', 'title', 'head', 'base'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_pr_comment: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Comment on pull request',
    summaryTemplate: 'Comment on PR #{{pullNumber}} in {{owner}}/{{repo}}',
    consequences: 'A comment will be posted on the pull request.',
    idempotencyArgKeys: ['owner', 'repo', 'pullNumber', 'body'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_issue_create: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Create issue',
    summaryTemplate: 'Create issue "{{title}}" in {{owner}}/{{repo}}',
    consequences: 'A new issue will be created.',
    idempotencyArgKeys: ['owner', 'repo', 'title', 'body'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_issue_comment: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Comment on issue',
    summaryTemplate: 'Comment on issue #{{issueNumber}} in {{owner}}/{{repo}}',
    consequences: 'A comment will be posted on the issue.',
    idempotencyArgKeys: ['owner', 'repo', 'issueNumber', 'body'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_issue_update: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Update issue',
    summaryTemplate: 'Update issue #{{issueNumber}} in {{owner}}/{{repo}}',
    consequences: 'Issue fields (title, body, labels, assignees, state) may change.',
    idempotencyArgKeys: ['owner', 'repo', 'issueNumber', 'title', 'state'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_release_create_draft: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Create draft release',
    summaryTemplate: 'Draft release {{tag}} in {{owner}}/{{repo}}',
    consequences: 'A draft release will be created. It will not be published until you publish it.',
    idempotencyArgKeys: ['owner', 'repo', 'tag', 'name'],
    provider: ConnectorProvider.GITHUB,
  }),

  // GitHub high-risk
  github_repo_create: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Create repository',
    summaryTemplate: 'Create repository {{name}}',
    consequences: 'A new repository will be created under your account or org.',
    idempotencyArgKeys: ['name', 'private', 'description'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_repo_update: policy({
    risk: ConnectorActionRisk.LOW_RISK,
    title: 'Update repository settings',
    summaryTemplate: 'Update {{owner}}/{{repo}} settings',
    consequences: 'Repository metadata may change. Visibility changes are high-risk.',
    idempotencyArgKeys: ['owner', 'repo', 'description', 'private'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_repo_delete: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Delete repository',
    summaryTemplate: 'DELETE repository {{owner}}/{{repo}}',
    consequences: 'The repository and all its history, issues, and PRs will be permanently deleted.',
    idempotencyArgKeys: ['owner', 'repo'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_repo_archive: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Archive repository',
    summaryTemplate: 'Archive {{owner}}/{{repo}}',
    consequences: 'The repository will become read-only. Unarchiving requires admin access.',
    idempotencyArgKeys: ['owner', 'repo', 'archived'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_file_delete: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Delete GitHub file',
    summaryTemplate: 'Delete {{path}} from {{owner}}/{{repo}}',
    consequences: 'The file will be removed via a new commit on the target branch.',
    idempotencyArgKeys: ['owner', 'repo', 'path', 'branch', 'sha'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_branch_delete: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Delete GitHub branch',
    summaryTemplate: 'Delete branch {{branch}} in {{owner}}/{{repo}}',
    consequences: 'The branch ref will be deleted. Commits may become unreachable.',
    idempotencyArgKeys: ['owner', 'repo', 'branch'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_pr_merge: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Merge pull request',
    summaryTemplate: 'Merge PR #{{pullNumber}} in {{owner}}/{{repo}}',
    consequences: 'The pull request will be merged into the base branch. This may deploy code.',
    idempotencyArgKeys: ['owner', 'repo', 'pullNumber', 'mergeMethod'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_collaborator_remove: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Remove collaborator',
    summaryTemplate: 'Remove {{username}} from {{owner}}/{{repo}}',
    consequences: 'The user will lose access to the repository immediately.',
    idempotencyArgKeys: ['owner', 'repo', 'username'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_collaborator_invite: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Invite collaborator',
    summaryTemplate: 'Invite {{username}} to {{owner}}/{{repo}}',
    consequences: 'The user will gain repository access at the specified permission level.',
    idempotencyArgKeys: ['owner', 'repo', 'username', 'permission'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_release_publish: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Publish release',
    summaryTemplate: 'Publish release {{tag}} in {{owner}}/{{repo}}',
    consequences: 'The release will become public and may trigger deployment webhooks.',
    idempotencyArgKeys: ['owner', 'repo', 'releaseId'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_release_delete: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Delete release',
    summaryTemplate: 'Delete release {{releaseId}} in {{owner}}/{{repo}}',
    consequences: 'The release (and optionally its tag) will be removed.',
    idempotencyArgKeys: ['owner', 'repo', 'releaseId'],
    provider: ConnectorProvider.GITHUB,
  }),
  github_actions_dispatch: policy({
    risk: ConnectorActionRisk.HIGH_RISK,
    title: 'Dispatch workflow',
    summaryTemplate: 'Run workflow {{workflowId}} on {{ref}} in {{owner}}/{{repo}}',
    consequences: 'A GitHub Actions workflow will start and may deploy or mutate infrastructure.',
    idempotencyArgKeys: ['owner', 'repo', 'workflowId', 'ref'],
    provider: ConnectorProvider.GITHUB,
  }),
};

const WRITE_NAME_HINT =
  /(create|update|delete|send|write|push|merge|remove|trash|publish|dispatch|invite|archive|modify|put|post|patch)/i;

@Injectable()
export class ActionPolicyRegistry {
  get(toolName: string, args: Record<string, unknown> = {}): ActionPolicy {
    if (toolName === 'gmail_modify' && String(args.action ?? '') === 'trash') {
      return policy({
        risk: ConnectorActionRisk.HIGH_RISK,
        title: 'Trash Gmail message',
        summaryTemplate: 'Trash Gmail message {{messageId}}',
        consequences: 'The message will be moved to trash and may be permanently deleted later.',
        idempotencyArgKeys: ['messageId', 'action'],
        provider: ConnectorProvider.GOOGLE_GMAIL,
      });
    }

    if (
      toolName === 'github_repo_update' &&
      (args.private !== undefined || args.visibility !== undefined)
    ) {
      return policy({
        risk: ConnectorActionRisk.HIGH_RISK,
        title: 'Change repository visibility',
        summaryTemplate: 'Change visibility of {{owner}}/{{repo}}',
        consequences: 'Repository visibility will change. Private content may become public.',
        idempotencyArgKeys: ['owner', 'repo', 'private', 'visibility'],
        provider: ConnectorProvider.GITHUB,
      });
    }

    const known = BUILTIN_POLICIES[toolName];
    if (known) return known;

    if (toolName.startsWith('mcp_')) {
      return this.mcpPolicy(toolName);
    }

    return policy({
      risk: ConnectorActionRisk.HIGH_RISK,
      title: `Unknown action: ${toolName}`,
      consequences: 'This action is not recognized and requires explicit approval.',
      idempotencyArgKeys: Object.keys(args).sort(),
      provider: null,
    });
  }

  private mcpPolicy(toolName: string): ActionPolicy {
    const writeLike = WRITE_NAME_HINT.test(toolName);
    return policy({
      risk: writeLike ? ConnectorActionRisk.HIGH_RISK : ConnectorActionRisk.READ,
      title: writeLike ? `MCP write: ${toolName}` : `MCP read: ${toolName}`,
      consequences: writeLike
        ? 'This MCP tool may modify external systems. Explicit approval is required.'
        : 'No local changes; MCP tool will run read-only by name heuristic.',
      idempotencyArgKeys: [],
      provider: null,
    });
  }

  renderSummary(toolName: string, args: Record<string, unknown>): string {
    const p = this.get(toolName, args);
    return p.summaryTemplate.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
      const value = args[key];
      if (value == null) return '';
      const text = String(value);
      return text.length > 80 ? `${text.slice(0, 77)}...` : text;
    });
  }
}
