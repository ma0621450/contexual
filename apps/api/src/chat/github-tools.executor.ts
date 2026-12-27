import { Injectable } from '@nestjs/common';
import { ConnectorProvider } from '@contexual/database';
import type { ChatStreamEvent } from './chat.types';
import { ConnectorsService } from '../connectors/connectors.service';
import { GithubAdapter } from '../connectors/adapters/github.adapter';
import { ConnectorSupervisionService } from '../connector-supervision/connector-supervision.service';
import type { GithubToolName } from './chat-tools';
import { githubPermissionDeniedMessage } from './github-capabilities';
import { friendlyGithubError } from '../connectors/github-user-error';

@Injectable()
export class GithubToolsExecutor {
  constructor(
    private readonly connectors: ConnectorsService,
    private readonly github: GithubAdapter,
    private readonly supervision: ConnectorSupervisionService,
  ) {}

  async execute(
    name: GithubToolName | string,
    args: Record<string, unknown>,
    organizationId: string,
    userId: string,
    options?: { conversationId?: string | null; turnId?: string | null },
  ): Promise<{
    events: ChatStreamEvent[];
    text: string;
    hadResults: boolean;
  }> {
    const title = 'GitHub';
    const events: ChatStreamEvent[] = [
      {
        type: 'tool',
        title,
        status: 'running',
        detail: this.runningDetail(name, args),
      },
    ];
    try {
      const bypass = args.__supervisionBypass === true;
      const cleanArgs = { ...args };
      delete cleanArgs.__supervisionBypass;
      delete cleanArgs.confirm;

      if (!bypass) {
        const capabilities = await this.connectors.getGithubCapabilities(
          organizationId,
          userId,
        );
        if (
          capabilities &&
          !capabilities.allowedTools.includes(name as GithubToolName)
        ) {
          const text = githubPermissionDeniedMessage(String(name));
          events.push({
            type: 'tool',
            title,
            status: 'error',
            detail: text.slice(0, 160),
          });
          return { events, text, hadResults: true };
        }
        const connection = await this.connectors.resolvePluginConnection(
          organizationId,
          userId,
          ConnectorProvider.GITHUB,
        );
        const gate = await this.supervision.authorizeOrEnqueue(
          name,
          cleanArgs,
          {
            organizationId,
            userId,
            conversationId: options?.conversationId,
            turnId: options?.turnId,
            connectionId: connection?.id ?? null,
            provider: ConnectorProvider.GITHUB,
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

      const text = await this.run(name, cleanArgs, organizationId, userId);
      events.push({
        type: 'tool',
        title,
        status: 'done',
        detail: this.userFacingDetail(name, text, cleanArgs),
      });
      return { events, text, hadResults: true };
    } catch (error) {
      const raw =
        error instanceof Error ? error.message : 'GitHub tool failed';
      const message = friendlyGithubError(raw, args);
      events.push({
        type: 'tool',
        title,
        status: 'error',
        detail: message.slice(0, 160),
      });
      return { events, text: message, hadResults: false };
    }
  }

  /** Short chip text while a tool is running — never raw tool names. */
  private runningDetail(
    name: string,
    args: Record<string, unknown>,
  ): string {
    const repo =
      args.owner && args.repo
        ? `${String(args.owner)}/${String(args.repo)}`
        : null;
    if (repo) return repo.slice(0, 80);
    if (args.query != null && String(args.query).trim()) {
      return String(args.query).slice(0, 80);
    }
    if (name.startsWith('github_repo_')) return 'Repositories';
    if (name.startsWith('github_file_')) return 'Files';
    if (name.startsWith('github_branch_')) return 'Branches';
    if (name.startsWith('github_commit_')) return 'Commits';
    if (name.startsWith('github_pr_')) return 'Pull requests';
    if (name.startsWith('github_issue_')) return 'Issues';
    if (name.startsWith('github_actions_')) return 'Actions';
    if (name.startsWith('github_release_')) return 'Releases';
    if (name.startsWith('github_deployment_')) return 'Deployments';
    if (name.startsWith('github_collaborator_')) return 'Collaborators';
    return 'Working…';
  }

  /**
   * Short chip text for the UI. Tool result bodies stay model-only —
   * never surface "source of truth" / instruction lines to end users.
   */
  private userFacingDetail(
    name: string,
    text: string,
    args: Record<string, unknown>,
  ): string {
    const repo =
      args.owner && args.repo
        ? `${String(args.owner)}/${String(args.repo)}`
        : args.name
          ? String(args.name)
          : null;

    if (/Awaiting your approval/i.test(text)) {
      return 'Awaiting your approval';
    }

    if (name === 'github_repo_list') {
      const countMatch = text.match(/(\d+)\s+repositor/i);
      if (countMatch) {
        return countMatch[1] === '1'
          ? '1 repository'
          : `${countMatch[1]} repositories`;
      }
      return /0 repositories/i.test(text)
        ? 'No repositories found'
        : 'Repositories loaded';
    }

    const doneByName: Record<string, string> = {
      github_repo_get: repo ? `Loaded ${repo}` : 'Repository details',
      github_repo_create: repo ? `Created ${repo}` : 'Repository created',
      github_repo_update: repo ? `Updated ${repo}` : 'Repository updated',
      github_repo_delete: repo ? `Deleted ${repo}` : 'Repository deleted',
      github_repo_archive: repo ? `Archived ${repo}` : 'Repository archived',
      github_file_list: repo ? `Listed files in ${repo}` : 'Listed files',
      github_file_get: repo ? `Read file in ${repo}` : 'Read file',
      github_file_upsert: repo ? `Updated file in ${repo}` : 'File saved',
      github_file_delete: repo ? `Deleted file in ${repo}` : 'File deleted',
      github_branch_list: repo ? `Listed branches in ${repo}` : 'Listed branches',
      github_branch_create: 'Branch created',
      github_branch_delete: 'Branch deleted',
      github_commit_list: repo ? `Listed commits in ${repo}` : 'Listed commits',
      github_pr_list: repo ? `Listed pull requests in ${repo}` : 'Listed PRs',
      github_pr_get: 'Pull request loaded',
      github_pr_create: 'Pull request created',
      github_pr_comment: 'Comment added',
      github_pr_merge: 'Pull request merged',
      github_issue_list: repo ? `Listed issues in ${repo}` : 'Listed issues',
      github_issue_get: 'Issue loaded',
      github_issue_create: 'Issue created',
      github_issue_comment: 'Comment added',
      github_issue_update: 'Issue updated',
      github_actions_list_runs: 'Listed workflow runs',
      github_actions_dispatch: 'Workflow triggered',
      github_release_list: 'Listed releases',
      github_release_create_draft: 'Draft release created',
      github_release_publish: 'Release published',
      github_release_delete: 'Release deleted',
      github_deployment_list: 'Listed deployments',
      github_collaborator_invite: 'Invite sent',
      github_collaborator_remove: 'Collaborator removed',
    };

    return (doneByName[name] ?? (repo ? `Done · ${repo}` : 'Done')).slice(
      0,
      100,
    );
  }

  private async run(
    name: string,
    args: Record<string, unknown>,
    organizationId: string,
    userId: string,
  ): Promise<string> {
    return this.withAuthRetry(organizationId, userId, async (token) => {
      const owner = String(args.owner ?? '');
      const repo = String(args.repo ?? '');

      switch (name) {
        case 'github_repo_list': {
          const repos = await this.github.listRepos(token, {
            query: args.query != null ? String(args.query) : undefined,
            perPage:
              args.perPage != null
                ? Math.min(100, Math.max(1, Number(args.perPage) || 30))
                : undefined,
          });
          if (!repos.length) {
            return [
              'GitHub results (live) — 0 repositories.',
              'No repositories found for the connected GitHub account (or the token lacks repository access).',
              'Do not ask the user for a username or profile URL; tell them to check GitHub App permissions / reconnect if this is unexpected.',
            ].join('\n');
          }
          return [
            `GitHub results (live) — ${repos.length} repositor${repos.length === 1 ? 'y' : 'ies'} from the connected account.`,
            'Use these as the source of truth. Do not ask for a GitHub username or profile URL.',
            '',
            ...repos.map(
              (r) =>
                `- **${r.fullName}** (${r.private ? 'private' : 'public'}${r.archived ? ', archived' : ''}) — ${r.description ?? ''}\n  ${r.htmlUrl}`,
            ),
          ].join('\n');
        }
        case 'github_repo_get': {
          const data = await this.github.getRepo(token, owner, repo);
          return [
            `GitHub results (live) — ${data.fullName} details`,
            JSON.stringify(data, null, 2),
          ].join('\n');
        }
        case 'github_file_get':
        case 'github_file_list': {
          const path = String(args.path ?? '');
          const content = await this.github.getFileContent(
            token,
            owner,
            repo,
            path,
            args.ref != null ? String(args.ref) : undefined,
          );
          const label = `${owner}/${repo}`;
          if (content.type === 'dir') {
            const where = path.trim()
              ? `files at ${path}`
              : 'root files';
            return [
              `GitHub results (live) — ${label} ${where}`,
              content.entries.map((e) => `- ${e.type}: ${e.path}`).join('\n') ||
                '(empty directory)',
            ].join('\n');
          }
          if (content.type === 'file') {
            return [
              `GitHub results (live) — ${label} file ${content.path}`,
              `sha ${content.sha}`,
              content.text,
            ].join('\n');
          }
          return JSON.stringify(content);
        }
        case 'github_branch_list': {
          const branches = await this.github.listBranches(token, owner, repo);
          return branches
            .map((b) => `- ${b.name} (${b.sha.slice(0, 7)}${b.protected ? ', protected' : ''})`)
            .join('\n');
        }
        case 'github_commit_list': {
          const commits = await this.github.listCommits(
            token,
            owner,
            repo,
            args.sha != null ? String(args.sha) : undefined,
          );
          return commits
            .map((c) => `- ${c.sha.slice(0, 7)} ${c.message} — ${c.author}`)
            .join('\n');
        }
        case 'github_pr_list': {
          const prs = await this.github.listPullRequests(
            token,
            owner,
            repo,
            (args.state as 'open' | 'closed' | 'all') || 'open',
          );
          return prs
            .map(
              (pr) =>
                `- #${pr.number} ${pr.title} (${pr.state}${pr.draft ? ', draft' : ''}) ${pr.head}→${pr.base}\n  ${pr.htmlUrl}`,
            )
            .join('\n');
        }
        case 'github_pr_get': {
          const pr = await this.github.getPullRequest(
            token,
            owner,
            repo,
            Number(args.pullNumber),
          );
          return JSON.stringify(pr, null, 2);
        }
        case 'github_issue_list': {
          const issues = await this.github.listIssues(
            token,
            owner,
            repo,
            (args.state as 'open' | 'closed' | 'all') || 'open',
          );
          return issues
            .map((i) => `- #${i.number} ${i.title} (${i.state})\n  ${i.htmlUrl}`)
            .join('\n');
        }
        case 'github_issue_get': {
          const issue = await this.github.getIssue(
            token,
            owner,
            repo,
            Number(args.issueNumber),
          );
          return JSON.stringify(issue, null, 2);
        }
        case 'github_actions_list_runs': {
          const runs = await this.github.listWorkflowRuns(token, owner, repo);
          return runs
            .map(
              (r) =>
                `- ${r.name} #${r.id}: ${r.status}/${r.conclusion ?? '—'} on ${r.headBranch}\n  ${r.htmlUrl}`,
            )
            .join('\n');
        }
        case 'github_release_list': {
          const releases = await this.github.listReleases(token, owner, repo);
          return releases
            .map(
              (r) =>
                `- ${r.tag} ${r.name ?? ''} (${r.draft ? 'draft' : 'published'})\n  ${r.htmlUrl}`,
            )
            .join('\n');
        }
        case 'github_deployment_list': {
          const deployments = await this.github.listDeployments(
            token,
            owner,
            repo,
          );
          return deployments
            .map(
              (d) =>
                `- #${d.id} ${d.environment} @ ${d.ref} (${d.sha.slice(0, 7)})`,
            )
            .join('\n');
        }
        case 'github_file_upsert': {
          const result = await this.github.upsertFile(token, {
            owner,
            repo,
            path: String(args.path ?? ''),
            content: String(args.content ?? ''),
            message: String(args.message ?? 'Update via Contexual'),
            branch: args.branch != null ? String(args.branch) : undefined,
            sha: args.sha != null ? String(args.sha) : undefined,
          });
          return `File written successfully.\n${JSON.stringify(result)}`;
        }
        case 'github_branch_create': {
          const result = await this.github.createBranch(
            token,
            owner,
            repo,
            String(args.branch ?? ''),
            String(args.from ?? 'main'),
          );
          return `Branch created.\n${JSON.stringify(result)}`;
        }
        case 'github_pr_create': {
          const result = await this.github.createPullRequest(token, {
            owner,
            repo,
            title: String(args.title ?? ''),
            head: String(args.head ?? ''),
            base: String(args.base ?? 'main'),
            body: args.body != null ? String(args.body) : undefined,
            draft: args.draft === true,
          });
          return `Pull request created.\n${JSON.stringify(result)}`;
        }
        case 'github_pr_comment': {
          const result = await this.github.commentOnPullRequest(
            token,
            owner,
            repo,
            Number(args.pullNumber),
            String(args.body ?? ''),
          );
          return `PR comment posted.\n${JSON.stringify(result)}`;
        }
        case 'github_issue_create': {
          const result = await this.github.createIssue(token, {
            owner,
            repo,
            title: String(args.title ?? ''),
            body: args.body != null ? String(args.body) : undefined,
            labels: args.labels
              ? String(args.labels)
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : undefined,
            assignees: args.assignees
              ? String(args.assignees)
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : undefined,
          });
          return `Issue created.\n${JSON.stringify(result)}`;
        }
        case 'github_issue_comment': {
          const result = await this.github.commentOnIssue(
            token,
            owner,
            repo,
            Number(args.issueNumber),
            String(args.body ?? ''),
          );
          return `Issue comment posted.\n${JSON.stringify(result)}`;
        }
        case 'github_issue_update': {
          const result = await this.github.updateIssue(token, {
            owner,
            repo,
            issueNumber: Number(args.issueNumber),
            title: args.title != null ? String(args.title) : undefined,
            body: args.body != null ? String(args.body) : undefined,
            state:
              args.state === 'open' || args.state === 'closed'
                ? args.state
                : undefined,
            labels: args.labels
              ? String(args.labels)
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean)
              : undefined,
          });
          return `Issue updated.\n${JSON.stringify(result)}`;
        }
        case 'github_release_create_draft': {
          const result = await this.github.createDraftRelease(token, {
            owner,
            repo,
            tag: String(args.tag ?? ''),
            name: args.name != null ? String(args.name) : undefined,
            body: args.body != null ? String(args.body) : undefined,
          });
          return `Draft release created.\n${JSON.stringify(result)}`;
        }
        case 'github_repo_create': {
          const privateRaw = args.private;
          const isPrivate =
            privateRaw === false ||
            privateRaw === 'false' ||
            privateRaw === '0'
              ? false
              : true;
          const result = await this.github.createRepo(token, {
            name: String(args.name ?? ''),
            description:
              args.description != null ? String(args.description) : undefined,
            private: isPrivate,
          });
          return `Repository created.\n${JSON.stringify(result)}`;
        }
        case 'github_repo_update': {
          const result = await this.github.updateRepo(token, {
            owner,
            repo,
            description:
              args.description != null ? String(args.description) : undefined,
            private:
              typeof args.private === 'boolean' ? args.private : undefined,
            archived:
              typeof args.archived === 'boolean' ? args.archived : undefined,
          });
          return `Repository updated.\n${JSON.stringify(result)}`;
        }
        case 'github_repo_archive': {
          const archived = args.archived !== false;
          const result = await this.github.updateRepo(token, {
            owner,
            repo,
            archived,
          });
          return `Repository ${archived ? 'archived' : 'unarchived'}.\n${JSON.stringify(result)}`;
        }
        case 'github_repo_delete': {
          const result = await this.github.deleteRepo(token, owner, repo);
          return `Repository deleted.\n${JSON.stringify(result)}`;
        }
        case 'github_file_delete': {
          const result = await this.github.deleteFile(token, {
            owner,
            repo,
            path: String(args.path ?? ''),
            message: String(args.message ?? 'Delete via Contexual'),
            sha: String(args.sha ?? ''),
            branch: args.branch != null ? String(args.branch) : undefined,
          });
          return `File deleted.\n${JSON.stringify(result)}`;
        }
        case 'github_branch_delete': {
          const result = await this.github.deleteBranch(
            token,
            owner,
            repo,
            String(args.branch ?? ''),
          );
          return `Branch deleted.\n${JSON.stringify(result)}`;
        }
        case 'github_pr_merge': {
          const result = await this.github.mergePullRequest(token, {
            owner,
            repo,
            pullNumber: Number(args.pullNumber),
            mergeMethod:
              args.mergeMethod === 'squash' || args.mergeMethod === 'rebase'
                ? args.mergeMethod
                : 'merge',
          });
          return `Pull request merge result.\n${JSON.stringify(result)}`;
        }
        case 'github_collaborator_invite': {
          const result = await this.github.inviteCollaborator(
            token,
            owner,
            repo,
            String(args.username ?? ''),
            (args.permission as 'pull' | 'push' | 'admin') || 'push',
          );
          return `Collaborator invited.\n${JSON.stringify(result)}`;
        }
        case 'github_collaborator_remove': {
          const result = await this.github.removeCollaborator(
            token,
            owner,
            repo,
            String(args.username ?? ''),
          );
          return `Collaborator removed.\n${JSON.stringify(result)}`;
        }
        case 'github_release_publish': {
          const result = await this.github.publishRelease(
            token,
            owner,
            repo,
            Number(args.releaseId),
          );
          return `Release published.\n${JSON.stringify(result)}`;
        }
        case 'github_release_delete': {
          const result = await this.github.deleteRelease(
            token,
            owner,
            repo,
            Number(args.releaseId),
          );
          return `Release deleted.\n${JSON.stringify(result)}`;
        }
        case 'github_actions_dispatch': {
          const result = await this.github.dispatchWorkflow(token, {
            owner,
            repo,
            workflowId: String(args.workflowId ?? ''),
            ref: String(args.ref ?? 'main'),
          });
          return `Workflow dispatched.\n${JSON.stringify(result)}`;
        }
        default:
          return `Unsupported GitHub tool: ${name}`;
      }
    });
  }

  private async withAuthRetry(
    organizationId: string,
    userId: string,
    fn: (token: string) => Promise<string>,
  ) {
    const connection = await this.connectors.resolvePluginConnection(
      organizationId,
      userId,
      ConnectorProvider.GITHUB,
    );
    if (!connection) {
      throw new Error(
        'GitHub is not connected. Open Dashboard → Connectors and connect GitHub, then retry.',
      );
    }
    try {
      const token = await this.connectors.getValidAccessToken(connection);
      return await fn(token);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (/401|unauthorized|bad credentials/i.test(message)) {
        const token = await this.connectors.getValidAccessToken(connection, {
          forceRefresh: true,
        });
        return fn(token);
      }
      throw error;
    }
  }
}
