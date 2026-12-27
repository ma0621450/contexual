import { ConnectorProvider } from '@contexual/database';
import {
  calendarListArgsFromQuery,
  isGmailSearchIntent,
  isGoogleCalendarListIntent,
  isGoogleDeterministicMutationIntent,
  shouldSkipLibrarySearchForGoogle,
  toGmailSearchQuery,
} from './google-intents';
import {
  extractGithubOwnerRepo,
  isGithubDeterministicMutationIntent,
  isGithubDeterministicReadIntent,
  isGithubPrLandTurn,
  isGithubRepoDeleteTurn,
  isGithubRepoInspectIntent,
  isGithubRepoListIntent,
  shouldSkipLibrarySearchForGithub,
} from './github-intents';

export {
  calendarListArgsFromQuery,
  extractDriveTitle,
  extractEmailAddress,
  isGmailSearchIntent,
  isGmailSendIntent,
  isGmailTrashIntent,
  isGoogleCalendarCreateIntent,
  isGoogleCalendarDeleteIntent,
  isGoogleCalendarListIntent,
  isGoogleCalendarUpdateIntent,
  isGoogleDeterministicMutationIntent,
  isGoogleDriveDeleteIntent,
  isGoogleDriveUpdateIntent,
  isGoogleDriveWriteIntent,
  shouldSkipLibrarySearchForGoogle,
  toGmailSearchQuery,
} from './google-intents';

export {
  extractGithubCommitMessage,
  extractGithubCreateRepoDescription,
  extractGithubCreateRepoName,
  extractGithubCreateRepoPrivate,
  extractGithubDeleteRepoName,
  extractGithubRepoNameFromContext,
  extractGithubFileUpsertSpecs,
  extractGithubOwnerRepo,
  GITHUB_KEY_FILE_CANDIDATES,
  hasGithubDeepContext,
  isGithubDeterministicMutationIntent,
  isGithubDeterministicReadIntent,
  isGithubFileWriteIntent,
  isGithubPrCreateIntent,
  isGithubPrLandFollowUp,
  isGithubPrLandIntent,
  isGithubPrLandTurn,
  isGithubPrMergeIntent,
  isGithubRepoCreateIntent,
  isGithubRepoDeleteIntent,
  isGithubRepoDeleteTurn,
  isGithubRepoGetIntent,
  isGithubRepoInspectIntent,
  isGithubRepoListIntent,
  isGithubRepoUpdateIntent,
  extractGithubBaseBranch,
  extractGithubHeadBranch,
  extractGithubPullNumber,
  extractGithubPullNumberFromToolText,
  findGithubOpenPrNumber,
  parseGithubBranchNamesFromContext,
  resolveGithubHeadBranch,
  parseGithubFullNamesFromContext,
  resolveGithubInspectTargets,
  resolveGithubRepoByName,
  shouldSkipLibrarySearchForGithub,
} from './github-intents';

export type GithubToolName =
  | 'github_repo_list'
  | 'github_repo_get'
  | 'github_repo_create'
  | 'github_repo_update'
  | 'github_repo_delete'
  | 'github_repo_archive'
  | 'github_file_get'
  | 'github_file_list'
  | 'github_file_upsert'
  | 'github_file_delete'
  | 'github_branch_list'
  | 'github_branch_create'
  | 'github_branch_delete'
  | 'github_commit_list'
  | 'github_pr_list'
  | 'github_pr_get'
  | 'github_pr_create'
  | 'github_pr_comment'
  | 'github_pr_merge'
  | 'github_issue_list'
  | 'github_issue_get'
  | 'github_issue_create'
  | 'github_issue_comment'
  | 'github_issue_update'
  | 'github_actions_list_runs'
  | 'github_actions_dispatch'
  | 'github_release_list'
  | 'github_release_create_draft'
  | 'github_release_publish'
  | 'github_release_delete'
  | 'github_deployment_list'
  | 'github_collaborator_invite'
  | 'github_collaborator_remove';

export type BuiltinAgentToolName =
  | 'web_search'
  | 'read_url'
  | 'search_files'
  | 'google_drive_search'
  | 'google_drive_read'
  | 'google_drive_create'
  | 'google_drive_update'
  | 'google_drive_delete'
  | 'gmail_search'
  | 'gmail_read'
  | 'gmail_send'
  | 'gmail_draft'
  | 'gmail_modify'
  | 'google_calendar_list'
  | 'google_calendar_get'
  | 'google_calendar_create'
  | 'google_calendar_update'
  | 'google_calendar_delete'
  | GithubToolName;

/** Built-in tools plus dynamically namespaced MCP tools (`mcp_<server>_<tool>`). */
export type AgentToolName = BuiltinAgentToolName | (string & {});

export type AgentToolDefinition = {
  name: AgentToolName;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string }>;
    required: string[];
  };
};

const GITHUB_TOOL_NAMES: GithubToolName[] = [
  'github_repo_list',
  'github_repo_get',
  'github_repo_create',
  'github_repo_update',
  'github_repo_delete',
  'github_repo_archive',
  'github_file_get',
  'github_file_list',
  'github_file_upsert',
  'github_file_delete',
  'github_branch_list',
  'github_branch_create',
  'github_branch_delete',
  'github_commit_list',
  'github_pr_list',
  'github_pr_get',
  'github_pr_create',
  'github_pr_comment',
  'github_pr_merge',
  'github_issue_list',
  'github_issue_get',
  'github_issue_create',
  'github_issue_comment',
  'github_issue_update',
  'github_actions_list_runs',
  'github_actions_dispatch',
  'github_release_list',
  'github_release_create_draft',
  'github_release_publish',
  'github_release_delete',
  'github_deployment_list',
  'github_collaborator_invite',
  'github_collaborator_remove',
];

const BUILTIN_NAMES = new Set<string>([
  'web_search',
  'read_url',
  'search_files',
  'google_drive_search',
  'google_drive_read',
  'google_drive_create',
  'google_drive_update',
  'google_drive_delete',
  'gmail_search',
  'gmail_read',
  'gmail_send',
  'gmail_draft',
  'gmail_modify',
  'google_calendar_list',
  'google_calendar_get',
  'google_calendar_create',
  'google_calendar_update',
  'google_calendar_delete',
  ...GITHUB_TOOL_NAMES,
]);

const OWNER_REPO = {
  owner: { type: 'string', description: 'Repository owner (user or org login)' },
  repo: { type: 'string', description: 'Repository name' },
};

export function isBuiltinAgentTool(
  name: string,
): name is BuiltinAgentToolName {
  return BUILTIN_NAMES.has(name);
}

const CONFIRM = {
  type: 'boolean',
  description:
    'Must be true after the user explicitly confirmed this write/delete/send action',
};

export const AGENT_TOOLS: AgentToolDefinition[] = [
  {
    name: 'web_search',
    description:
      'Search the live web for current information. Use when the user needs facts that may have changed, a URL, or a company/product page.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query or URL/domain to look up',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_url',
    description: 'Fetch and read the text of a specific http(s) page.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Absolute URL to fetch' },
      },
      required: ['url'],
    },
  },
  {
    name: 'search_files',
    description:
      'Search this workspace file library for relevant document excerpts.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Keywords or question to match against files',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'google_drive_search',
    description: 'Search files in the connected Google Drive (live).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search text' },
      },
      required: ['query'],
    },
  },
  {
    name: 'google_drive_read',
    description: 'Read a Google Drive file by id (exports Docs/Sheets to text).',
    parameters: {
      type: 'object',
      properties: {
        fileId: { type: 'string', description: 'Drive file id' },
      },
      required: ['fileId'],
    },
  },
  {
    name: 'google_drive_create',
    description:
      'Create a file or Google Doc in Drive. When the user explicitly asks you to create a doc/file, call this in the same turn with confirm=true and the full content — do not only draft text in chat. Use mimeType application/vnd.google-apps.document for a Google Doc.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'File name' },
        content: { type: 'string', description: 'File text content' },
        mimeType: {
          type: 'string',
          description:
            'MIME type (text/plain, application/vnd.google-apps.document, etc.)',
        },
        confirm: CONFIRM,
      },
      required: ['name', 'content', 'confirm'],
    },
  },
  {
    name: 'google_drive_update',
    description:
      'Update a Drive file name and/or content. Requires confirm=true.',
    parameters: {
      type: 'object',
      properties: {
        fileId: { type: 'string', description: 'Drive file id' },
        name: { type: 'string', description: 'New name' },
        content: { type: 'string', description: 'New text content' },
        mimeType: { type: 'string', description: 'Content MIME type' },
        confirm: CONFIRM,
      },
      required: ['fileId', 'confirm'],
    },
  },
  {
    name: 'google_drive_delete',
    description:
      'Move a Drive file to Trash. Requires confirm=true. Prefer this over telling the user to trash manually.',
    parameters: {
      type: 'object',
      properties: {
        fileId: { type: 'string', description: 'Drive file id' },
        confirm: CONFIRM,
      },
      required: ['fileId', 'confirm'],
    },
  },
  {
    name: 'gmail_search',
    description: 'Search Gmail messages (live).',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Gmail search query (from:, subject:, newer_than:, etc.)',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'gmail_read',
    description: 'Read a Gmail message by id.',
    parameters: {
      type: 'object',
      properties: {
        messageId: { type: 'string', description: 'Gmail message id' },
      },
      required: ['messageId'],
    },
  },
  {
    name: 'gmail_send',
    description: 'Send an email via Gmail. Requires confirm=true.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email' },
        subject: { type: 'string', description: 'Subject' },
        body: { type: 'string', description: 'Plain text body' },
        cc: { type: 'string', description: 'Optional CC' },
        confirm: CONFIRM,
      },
      required: ['to', 'subject', 'body', 'confirm'],
    },
  },
  {
    name: 'gmail_draft',
    description: 'Create a Gmail draft. Requires confirm=true.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email' },
        subject: { type: 'string', description: 'Subject' },
        body: { type: 'string', description: 'Plain text body' },
        confirm: CONFIRM,
      },
      required: ['to', 'subject', 'body', 'confirm'],
    },
  },
  {
    name: 'gmail_modify',
    description:
      'Modify Gmail labels or trash a message. Use action trash|archive|star|unstar. confirm=true is required only for trash.',
    parameters: {
      type: 'object',
      properties: {
        messageId: { type: 'string', description: 'Gmail message id' },
        action: {
          type: 'string',
          description: 'trash | archive | star | unstar',
        },
        confirm: CONFIRM,
      },
      required: ['messageId', 'action'],
    },
  },
  {
    name: 'google_calendar_list',
    description: 'List upcoming Google Calendar events (live).',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional text filter' },
        timeMin: { type: 'string', description: 'ISO start (default now)' },
        timeMax: { type: 'string', description: 'ISO end' },
      },
      required: [],
    },
  },
  {
    name: 'google_calendar_get',
    description: 'Get a calendar event by id.',
    parameters: {
      type: 'object',
      properties: {
        eventId: { type: 'string', description: 'Calendar event id' },
      },
      required: ['eventId'],
    },
  },
  {
    name: 'google_calendar_create',
    description: 'Create a calendar event. Requires confirm=true.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'Event title' },
        start: {
          type: 'string',
          description: 'ISO dateTime or YYYY-MM-DD',
        },
        end: { type: 'string', description: 'ISO dateTime or YYYY-MM-DD' },
        description: { type: 'string', description: 'Details' },
        location: { type: 'string', description: 'Location' },
        attendees: {
          type: 'string',
          description: 'Comma-separated attendee emails',
        },
        confirm: CONFIRM,
      },
      required: ['summary', 'start', 'end', 'confirm'],
    },
  },
  {
    name: 'google_calendar_update',
    description: 'Update a calendar event. Requires confirm=true.',
    parameters: {
      type: 'object',
      properties: {
        eventId: { type: 'string', description: 'Event id' },
        summary: { type: 'string', description: 'Title' },
        start: { type: 'string', description: 'ISO start' },
        end: { type: 'string', description: 'ISO end' },
        description: { type: 'string', description: 'Details' },
        location: { type: 'string', description: 'Location' },
        confirm: CONFIRM,
      },
      required: ['eventId', 'confirm'],
    },
  },
  {
    name: 'google_calendar_delete',
    description: 'Delete a calendar event. Requires confirm=true.',
    parameters: {
      type: 'object',
      properties: {
        eventId: { type: 'string', description: 'Event id' },
        confirm: CONFIRM,
      },
      required: ['eventId', 'confirm'],
    },
  },
  // GitHub
  {
    name: 'github_repo_list',
    description:
      'List or search GitHub repositories for the connected account. Call this first when the user asks about their repos. For complexity/structure questions, continue with github_repo_get and github_file_list on the chosen repo(s) in the same turn.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional search query' },
      },
      required: [],
    },
  },
  {
    name: 'github_repo_get',
    description:
      'Get details for a GitHub repository (owner/repo). Use after listing or when the user names a repo.',
    parameters: {
      type: 'object',
      properties: { ...OWNER_REPO },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_repo_create',
    description: 'Create a new GitHub repository. Sensitive actions require user approval.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Repository name' },
        description: { type: 'string', description: 'Description' },
        private: { type: 'string', description: 'true/false; default true' },
      },
      required: ['name'],
    },
  },
  {
    name: 'github_repo_update',
    description: 'Update repository settings (description, visibility). Visibility changes require approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        description: { type: 'string', description: 'New description' },
        private: { type: 'string', description: 'true/false for visibility' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_repo_delete',
    description: 'Permanently delete a repository. Always requires explicit user approval.',
    parameters: {
      type: 'object',
      properties: { ...OWNER_REPO },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_repo_archive',
    description: 'Archive or unarchive a repository. Always requires explicit user approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        archived: { type: 'string', description: 'true to archive, false to unarchive' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_file_get',
    description:
      'Read a file from a GitHub repository. After listing the root, read package.json, README.md, and other key config files before answering about structure or complexity.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        path: { type: 'string', description: 'File path' },
        ref: { type: 'string', description: 'Branch, tag, or commit SHA' },
      },
      required: ['owner', 'repo', 'path'],
    },
  },
  {
    name: 'github_file_list',
    description:
      'List files in a directory of a GitHub repository. Use path="" for the repo root when inspecting structure.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        path: { type: 'string', description: 'Directory path (empty for root)' },
        ref: { type: 'string', description: 'Branch, tag, or commit SHA' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_file_upsert',
    description: 'Create or update a file via commit. May require user approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        path: { type: 'string', description: 'File path' },
        content: { type: 'string', description: 'Full file contents' },
        message: { type: 'string', description: 'Commit message' },
        branch: { type: 'string', description: 'Target branch' },
        sha: { type: 'string', description: 'Existing file SHA when updating' },
      },
      required: ['owner', 'repo', 'path', 'content', 'message'],
    },
  },
  {
    name: 'github_file_delete',
    description: 'Delete a file via commit. Always requires explicit user approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        path: { type: 'string', description: 'File path' },
        sha: { type: 'string', description: 'Current blob SHA' },
        message: { type: 'string', description: 'Commit message' },
        branch: { type: 'string', description: 'Target branch' },
      },
      required: ['owner', 'repo', 'path', 'sha'],
    },
  },
  {
    name: 'github_branch_list',
    description: 'List branches in a repository.',
    parameters: {
      type: 'object',
      properties: { ...OWNER_REPO },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_branch_create',
    description: 'Create a branch from an existing ref.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        branch: { type: 'string', description: 'New branch name' },
        from: { type: 'string', description: 'Source branch (default main)' },
      },
      required: ['owner', 'repo', 'branch'],
    },
  },
  {
    name: 'github_branch_delete',
    description: 'Delete a branch. Always requires explicit user approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        branch: { type: 'string', description: 'Branch to delete' },
      },
      required: ['owner', 'repo', 'branch'],
    },
  },
  {
    name: 'github_commit_list',
    description: 'List recent commits.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        sha: { type: 'string', description: 'Branch or commit SHA' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_pr_list',
    description: 'List pull requests.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        state: { type: 'string', description: 'open | closed | all' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_pr_get',
    description: 'Get a pull request by number.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pullNumber: { type: 'string', description: 'PR number' },
      },
      required: ['owner', 'repo', 'pullNumber'],
    },
  },
  {
    name: 'github_pr_create',
    description: 'Create a pull request.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        title: { type: 'string', description: 'PR title' },
        head: { type: 'string', description: 'Head branch' },
        base: { type: 'string', description: 'Base branch' },
        body: { type: 'string', description: 'PR body' },
      },
      required: ['owner', 'repo', 'title', 'head', 'base'],
    },
  },
  {
    name: 'github_pr_comment',
    description: 'Comment on a pull request.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pullNumber: { type: 'string', description: 'PR number' },
        body: { type: 'string', description: 'Comment body' },
      },
      required: ['owner', 'repo', 'pullNumber', 'body'],
    },
  },
  {
    name: 'github_pr_merge',
    description: 'Merge a pull request. Always requires explicit user approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        pullNumber: { type: 'string', description: 'PR number' },
        mergeMethod: { type: 'string', description: 'merge | squash | rebase' },
      },
      required: ['owner', 'repo', 'pullNumber'],
    },
  },
  {
    name: 'github_issue_list',
    description: 'List issues (excludes PRs).',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        state: { type: 'string', description: 'open | closed | all' },
      },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_issue_get',
    description: 'Get an issue by number.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        issueNumber: { type: 'string', description: 'Issue number' },
      },
      required: ['owner', 'repo', 'issueNumber'],
    },
  },
  {
    name: 'github_issue_create',
    description: 'Create an issue.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        title: { type: 'string', description: 'Issue title' },
        body: { type: 'string', description: 'Issue body' },
        labels: { type: 'string', description: 'Comma-separated labels' },
        assignees: { type: 'string', description: 'Comma-separated assignees' },
      },
      required: ['owner', 'repo', 'title'],
    },
  },
  {
    name: 'github_issue_comment',
    description: 'Comment on an issue.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        issueNumber: { type: 'string', description: 'Issue number' },
        body: { type: 'string', description: 'Comment body' },
      },
      required: ['owner', 'repo', 'issueNumber', 'body'],
    },
  },
  {
    name: 'github_issue_update',
    description: 'Update an issue (title, body, state, labels).',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        issueNumber: { type: 'string', description: 'Issue number' },
        title: { type: 'string', description: 'New title' },
        body: { type: 'string', description: 'New body' },
        state: { type: 'string', description: 'open | closed' },
        labels: { type: 'string', description: 'Comma-separated labels' },
      },
      required: ['owner', 'repo', 'issueNumber'],
    },
  },
  {
    name: 'github_actions_list_runs',
    description: 'List recent GitHub Actions workflow runs.',
    parameters: {
      type: 'object',
      properties: { ...OWNER_REPO },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_actions_dispatch',
    description: 'Trigger a workflow_dispatch. Always requires explicit user approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        workflowId: { type: 'string', description: 'Workflow file name or id' },
        ref: { type: 'string', description: 'Git ref (branch/tag)' },
      },
      required: ['owner', 'repo', 'workflowId', 'ref'],
    },
  },
  {
    name: 'github_release_list',
    description: 'List releases.',
    parameters: {
      type: 'object',
      properties: { ...OWNER_REPO },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_release_create_draft',
    description: 'Create a draft release.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        tag: { type: 'string', description: 'Tag name' },
        name: { type: 'string', description: 'Release title' },
        body: { type: 'string', description: 'Release notes' },
      },
      required: ['owner', 'repo', 'tag'],
    },
  },
  {
    name: 'github_release_publish',
    description: 'Publish a draft release. Always requires explicit user approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        releaseId: { type: 'string', description: 'Release id' },
      },
      required: ['owner', 'repo', 'releaseId'],
    },
  },
  {
    name: 'github_release_delete',
    description: 'Delete a release. Always requires explicit user approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        releaseId: { type: 'string', description: 'Release id' },
      },
      required: ['owner', 'repo', 'releaseId'],
    },
  },
  {
    name: 'github_deployment_list',
    description: 'List deployments.',
    parameters: {
      type: 'object',
      properties: { ...OWNER_REPO },
      required: ['owner', 'repo'],
    },
  },
  {
    name: 'github_collaborator_invite',
    description: 'Invite a collaborator. Always requires explicit user approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        username: { type: 'string', description: 'GitHub username' },
        permission: { type: 'string', description: 'pull | push | admin' },
      },
      required: ['owner', 'repo', 'username'],
    },
  },
  {
    name: 'github_collaborator_remove',
    description: 'Remove a collaborator. Always requires explicit user approval.',
    parameters: {
      type: 'object',
      properties: {
        ...OWNER_REPO,
        username: { type: 'string', description: 'GitHub username' },
      },
      required: ['owner', 'repo', 'username'],
    },
  },
];

const DRIVE_TOOLS = new Set([
  'google_drive_search',
  'google_drive_read',
  'google_drive_create',
  'google_drive_update',
  'google_drive_delete',
]);
const GMAIL_TOOLS = new Set([
  'gmail_search',
  'gmail_read',
  'gmail_send',
  'gmail_draft',
  'gmail_modify',
]);
const CALENDAR_TOOLS = new Set([
  'google_calendar_list',
  'google_calendar_get',
  'google_calendar_create',
  'google_calendar_update',
  'google_calendar_delete',
]);
const GITHUB_TOOLS = new Set<string>(GITHUB_TOOL_NAMES);

export function isGithubToolName(name: string): name is GithubToolName {
  return GITHUB_TOOLS.has(name);
}

export function toolsForTurn(
  webSearch: boolean,
  connectedPlugins: ConnectorProvider[] = [],
  query = '',
  githubAllowedTools?: ReadonlySet<string> | null,
): AgentToolDefinition[] {
  const plugins = new Set(connectedPlugins);
  const skipLibrarySearch =
    shouldSkipLibrarySearchForGoogle(query) ||
    shouldSkipLibrarySearchForGithub(query);
  return AGENT_TOOLS.filter((tool) => {
    if (tool.name === 'web_search' || tool.name === 'read_url') {
      return webSearch;
    }
    if (tool.name === 'search_files') return !skipLibrarySearch;
    if (DRIVE_TOOLS.has(tool.name)) {
      return plugins.has(ConnectorProvider.GOOGLE_DRIVE);
    }
    if (GMAIL_TOOLS.has(tool.name)) {
      return plugins.has(ConnectorProvider.GOOGLE_GMAIL);
    }
    if (CALENDAR_TOOLS.has(tool.name)) {
      return plugins.has(ConnectorProvider.GOOGLE_CALENDAR);
    }
    if (GITHUB_TOOLS.has(tool.name)) {
      if (!plugins.has(ConnectorProvider.GITHUB)) return false;
      if (githubAllowedTools) return githubAllowedTools.has(tool.name);
      return true;
    }
    return false;
  });
}

export function toOpenAiTools(tools: AgentToolDefinition[]) {
  return tools.map((tool) => ({
    type: 'function' as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

export function toAnthropicTools(tools: AgentToolDefinition[]) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  }));
}

export function toGeminiTools(tools: AgentToolDefinition[]) {
  return [
    {
      functionDeclarations: tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      })),
    },
  ];
}

export function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function requireConfirm(args: Record<string, unknown>): string | null {
  if (args.confirm === true) return null;
  return 'This action was not executed. Propose the change to the user and only call again with confirm=true after they agree.';
}

/** Detect Google live tools that should run for this user query. */
export function googleToolsForQuery(
  query: string,
  connectedPlugins: ConnectorProvider[],
): Array<{ name: BuiltinAgentToolName; args: Record<string, unknown> }> {
  const plugins = new Set(connectedPlugins);
  const planned: Array<{
    name: BuiltinAgentToolName;
    args: Record<string, unknown>;
  }> = [];

  // Mutations are handled by ensure helpers — do not auto-search.
  if (isGoogleDeterministicMutationIntent(query)) {
    return planned;
  }

  const q = query.toLowerCase();
  const wantsDrive =
    plugins.has(ConnectorProvider.GOOGLE_DRIVE) &&
    (/\b(google\s*)?drive\b/.test(q) ||
      /\bin my drive\b/.test(q) ||
      /\b(my|the)\s+files?\b/.test(q) ||
      /\bgoogle\s+docs?\b/.test(q) ||
      /\bgoogle\s+sheets?\b/.test(q) ||
      /\bgoogle\s+slides?\b/.test(q) ||
      /\b(docs?|spreadsheets?|presentations?)\s+in\s+drive\b/.test(q));
  if (wantsDrive) {
    planned.push({
      name: 'google_drive_search',
      args: { query: query.slice(0, 200) },
    });
  }

  if (
    plugins.has(ConnectorProvider.GOOGLE_GMAIL) &&
    isGmailSearchIntent(query)
  ) {
    planned.push({
      name: 'gmail_search',
      args: { query: toGmailSearchQuery(query) },
    });
  }

  if (
    plugins.has(ConnectorProvider.GOOGLE_CALENDAR) &&
    isGoogleCalendarListIntent(query)
  ) {
    planned.push({
      name: 'google_calendar_list',
      args: calendarListArgsFromQuery(query),
    });
  }

  return planned;
}

/** Detect GitHub live tools that should run for this user query. */
export function githubToolsForQuery(
  query: string,
  connectedPlugins: ConnectorProvider[],
  recentText = '',
): Array<{ name: BuiltinAgentToolName; args: Record<string, unknown> }> {
  const plugins = new Set(connectedPlugins);
  const planned: Array<{
    name: BuiltinAgentToolName;
    args: Record<string, unknown>;
  }> = [];

  if (!plugins.has(ConnectorProvider.GITHUB)) return planned;

  // Writes are handled by ensureGithubMutations — do not plan reads from file paths.
  if (
    isGithubDeterministicMutationIntent(query) ||
    isGithubPrLandTurn(query, recentText) ||
    isGithubRepoDeleteTurn(query, recentText)
  ) {
    return planned;
  }

  const corpus = [query, recentText].filter(Boolean).join('\n');
  const needsList =
    isGithubRepoListIntent(query) || isGithubDeterministicReadIntent(query);
  if (needsList) {
    planned.push({ name: 'github_repo_list', args: {} });
  }

  const ownerRepo = extractGithubOwnerRepo(corpus);
  if (ownerRepo) {
    planned.push({
      name: 'github_repo_get',
      args: { owner: ownerRepo.owner, repo: ownerRepo.repo },
    });
    planned.push({
      name: 'github_file_list',
      args: { owner: ownerRepo.owner, repo: ownerRepo.repo, path: '' },
    });
  } else if (isGithubRepoInspectIntent(corpus) && !needsList) {
    // Named inspect without owner/repo yet — ensure helper will resolve after list.
    planned.push({ name: 'github_repo_list', args: {} });
  }

  return planned;
}
