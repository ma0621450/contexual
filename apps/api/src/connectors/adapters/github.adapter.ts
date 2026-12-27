import { Injectable } from '@nestjs/common';
import { ConnectorProvider } from '@contexual/database';
import type {
  ConnectorAdapter,
  ConnectorAuthStart,
  ConnectorFetchedFile,
  ConnectorFolder,
  ConnectorOAuthTokens,
  ConnectorRemoteFile,
  ListFilesResult,
} from '../connector.adapter';
import { GithubOAuthClient } from '../github-oauth.client';

@Injectable()
export class GithubAdapter implements ConnectorAdapter {
  readonly provider = ConnectorProvider.GITHUB;

  constructor(private readonly oauth: GithubOAuthClient) {}

  getAuthUrl(input: { state: string; redirectUri: string }): ConnectorAuthStart {
    return this.oauth.getAuthUrl(input);
  }

  exchangeCode(input: {
    code: string;
    redirectUri: string;
  }): Promise<ConnectorOAuthTokens> {
    return this.oauth.exchangeCode(input);
  }

  refreshAccessToken(refreshToken: string): Promise<ConnectorOAuthTokens> {
    return this.oauth.refreshAccessToken(refreshToken);
  }

  async revokeToken(token: string): Promise<void> {
    await this.oauth.revokeToken(token);
  }

  async listFolders(_accessToken: string): Promise<ConnectorFolder[]> {
    return [];
  }

  async listFilesInFolders(
    _accessToken: string,
    _folderIds: string[],
  ): Promise<ListFilesResult> {
    return { files: [], scopedFolderIds: [] };
  }

  async fetchFile(
    _accessToken: string,
    _file: ConnectorRemoteFile,
  ): Promise<ConnectorFetchedFile | null> {
    return null;
  }

  private async api<T>(
    accessToken: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const response = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'contexual-connectors',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `GitHub API ${method} ${path} failed (${response.status}): ${text.slice(0, 300)}`,
      );
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  /**
   * Classic OAuth scopes on this token. GitHub App user-to-server tokens
   * typically return an empty `X-OAuth-Scopes` header.
   */
  async getOAuthScopes(accessToken: string): Promise<string[]> {
    const response = await fetch('https://api.github.com/user', {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'contexual-connectors',
      },
    });
    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `GitHub API GET /user failed (${response.status}): ${text.slice(0, 300)}`,
      );
    }
    const header = response.headers.get('x-oauth-scopes') ?? '';
    return header
      .split(',')
      .map((scope) => scope.trim())
      .filter(Boolean);
  }

  /**
   * Installations of this GitHub App that the user-to-server token can see.
   * Each row includes the App's granted `permissions` object.
   */
  async listUserInstallations(accessToken: string) {
    const installations: Array<{
      id: number;
      accountLogin: string;
      permissions: Record<string, string>;
      repositorySelection: string;
    }> = [];
    for (let page = 1; page <= 10; page += 1) {
      const data = await this.api<{
        total_count?: number;
        installations?: Array<{
          id: number;
          account?: { login?: string } | null;
          permissions?: Record<string, string> | null;
          repository_selection?: string | null;
        }>;
      }>(
        accessToken,
        'GET',
        `/user/installations?per_page=100&page=${page}`,
      );
      const batch = data.installations ?? [];
      for (const row of batch) {
        installations.push({
          id: row.id,
          accountLogin: row.account?.login ?? '',
          permissions: row.permissions ?? {},
          repositorySelection: row.repository_selection ?? 'all',
        });
      }
      if (batch.length < 100) break;
    }
    return installations;
  }

  // --- Reads ---

  async listRepos(
    accessToken: string,
    options?: { query?: string; perPage?: number },
  ) {
    if (options?.query?.trim()) {
      const data = await this.api<{
        items: Array<{
          full_name: string;
          private: boolean;
          description: string | null;
          default_branch: string;
          html_url: string;
          archived: boolean;
        }>;
      }>(
        accessToken,
        'GET',
        `/search/repositories?q=${encodeURIComponent(options.query.trim())}&per_page=${options.perPage ?? 20}`,
      );
      return data.items.map((repo) => ({
        fullName: repo.full_name,
        private: repo.private,
        description: repo.description,
        defaultBranch: repo.default_branch,
        htmlUrl: repo.html_url,
        archived: repo.archived,
      }));
    }
    const data = await this.api<
      Array<{
        full_name: string;
        private: boolean;
        description: string | null;
        default_branch: string;
        html_url: string;
        archived?: boolean;
      }>
    >(
      accessToken,
      'GET',
      `/user/repos?per_page=${options?.perPage ?? 30}&sort=updated`,
    );
    return data.map((repo) => ({
      fullName: repo.full_name,
      private: repo.private,
      description: repo.description,
      defaultBranch: repo.default_branch,
      htmlUrl: repo.html_url,
      archived: repo.archived ?? false,
    }));
  }

  async getRepo(accessToken: string, owner: string, repo: string) {
    const data = await this.api<{
      full_name: string;
      private: boolean;
      description: string | null;
      default_branch: string;
      html_url: string;
      archived: boolean;
      visibility?: string;
      open_issues_count: number;
      forks_count: number;
      stargazers_count: number;
    }>(accessToken, 'GET', `/repos/${owner}/${repo}`);
    return {
      fullName: data.full_name,
      private: data.private,
      description: data.description,
      defaultBranch: data.default_branch,
      htmlUrl: data.html_url,
      archived: data.archived,
      visibility: data.visibility,
      openIssues: data.open_issues_count,
      forks: data.forks_count,
      stars: data.stargazers_count,
    };
  }

  async getFileContent(
    accessToken: string,
    owner: string,
    repo: string,
    path: string,
    ref?: string,
  ) {
    const qs = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    const data = await this.api<
      | Array<{ name: string; path: string; type: string; sha: string }>
      | {
          type: string;
          path: string;
          sha: string;
          size: number;
          content?: string;
          html_url?: string | null;
        }
    >(
      accessToken,
      'GET',
      `/repos/${owner}/${repo}/contents/${encodeURIComponent(path).replace(/%2F/g, '/')}${qs}`,
    );
    if (Array.isArray(data)) {
      return {
        type: 'dir' as const,
        entries: data.map((entry) => ({
          name: entry.name,
          path: entry.path,
          type: entry.type,
          sha: entry.sha,
        })),
      };
    }
    if (data.type !== 'file' || !data.content) {
      return { type: 'other' as const, data };
    }
    const text = Buffer.from(data.content, 'base64').toString('utf8');
    return {
      type: 'file' as const,
      path: data.path,
      sha: data.sha,
      size: data.size,
      text: text.slice(0, 100_000),
      htmlUrl: data.html_url,
    };
  }

  async listBranches(accessToken: string, owner: string, repo: string) {
    const data = await this.api<
      Array<{ name: string; commit: { sha: string }; protected: boolean }>
    >(accessToken, 'GET', `/repos/${owner}/${repo}/branches?per_page=100`);
    return data.map((b) => ({
      name: b.name,
      sha: b.commit.sha,
      protected: b.protected,
    }));
  }

  async listCommits(
    accessToken: string,
    owner: string,
    repo: string,
    sha?: string,
  ) {
    const qs = sha ? `&sha=${encodeURIComponent(sha)}` : '';
    const data = await this.api<
      Array<{
        sha: string;
        commit: {
          message: string;
          author?: { name?: string; date?: string } | null;
        };
        author?: { login?: string } | null;
        html_url: string;
      }>
    >(accessToken, 'GET', `/repos/${owner}/${repo}/commits?per_page=20${qs}`);
    return data.map((c) => ({
      sha: c.sha,
      message: c.commit.message.split('\n')[0],
      author: c.commit.author?.name ?? c.author?.login ?? null,
      date: c.commit.author?.date ?? null,
      htmlUrl: c.html_url,
    }));
  }

  async listPullRequests(
    accessToken: string,
    owner: string,
    repo: string,
    state: 'open' | 'closed' | 'all' = 'open',
  ) {
    const data = await this.api<
      Array<{
        number: number;
        title: string;
        state: string;
        user?: { login?: string } | null;
        html_url: string;
        draft?: boolean;
        head: { ref: string };
        base: { ref: string };
      }>
    >(
      accessToken,
      'GET',
      `/repos/${owner}/${repo}/pulls?state=${state}&per_page=20`,
    );
    return data.map((pr) => ({
      number: pr.number,
      title: pr.title,
      state: pr.state,
      user: pr.user?.login ?? null,
      htmlUrl: pr.html_url,
      draft: pr.draft,
      head: pr.head.ref,
      base: pr.base.ref,
    }));
  }

  async getPullRequest(
    accessToken: string,
    owner: string,
    repo: string,
    pullNumber: number,
  ) {
    const data = await this.api<{
      number: number;
      title: string;
      body: string | null;
      state: string;
      merged: boolean;
      mergeable: boolean | null;
      user?: { login?: string } | null;
      html_url: string;
      head: { ref: string };
      base: { ref: string };
    }>(accessToken, 'GET', `/repos/${owner}/${repo}/pulls/${pullNumber}`);
    return {
      number: data.number,
      title: data.title,
      body: data.body,
      state: data.state,
      merged: data.merged,
      mergeable: data.mergeable,
      user: data.user?.login ?? null,
      htmlUrl: data.html_url,
      head: data.head.ref,
      base: data.base.ref,
    };
  }

  async listIssues(
    accessToken: string,
    owner: string,
    repo: string,
    state: 'open' | 'closed' | 'all' = 'open',
  ) {
    const data = await this.api<
      Array<{
        number: number;
        title: string;
        state: string;
        user?: { login?: string } | null;
        html_url: string;
        labels?: Array<string | { name?: string }>;
        pull_request?: unknown;
      }>
    >(
      accessToken,
      'GET',
      `/repos/${owner}/${repo}/issues?state=${state}&per_page=20`,
    );
    return data
      .filter((issue) => !issue.pull_request)
      .map((issue) => ({
        number: issue.number,
        title: issue.title,
        state: issue.state,
        user: issue.user?.login ?? null,
        htmlUrl: issue.html_url,
        labels: (issue.labels ?? []).map((l) =>
          typeof l === 'string' ? l : l.name,
        ),
      }));
  }

  async getIssue(
    accessToken: string,
    owner: string,
    repo: string,
    issueNumber: number,
  ) {
    const data = await this.api<{
      number: number;
      title: string;
      body: string | null;
      state: string;
      user?: { login?: string } | null;
      html_url: string;
      labels?: Array<string | { name?: string }>;
      assignees?: Array<{ login: string }>;
    }>(accessToken, 'GET', `/repos/${owner}/${repo}/issues/${issueNumber}`);
    return {
      number: data.number,
      title: data.title,
      body: data.body,
      state: data.state,
      user: data.user?.login ?? null,
      htmlUrl: data.html_url,
      labels: (data.labels ?? []).map((l) =>
        typeof l === 'string' ? l : l.name,
      ),
      assignees: (data.assignees ?? []).map((a) => a.login),
    };
  }

  async listWorkflowRuns(accessToken: string, owner: string, repo: string) {
    const data = await this.api<{
      workflow_runs: Array<{
        id: number;
        name: string | null;
        status: string | null;
        conclusion: string | null;
        html_url: string;
        head_branch: string | null;
        event: string;
        created_at: string;
      }>;
    }>(
      accessToken,
      'GET',
      `/repos/${owner}/${repo}/actions/runs?per_page=15`,
    );
    return data.workflow_runs.map((run) => ({
      id: run.id,
      name: run.name,
      status: run.status,
      conclusion: run.conclusion,
      htmlUrl: run.html_url,
      headBranch: run.head_branch,
      event: run.event,
      createdAt: run.created_at,
    }));
  }

  async listReleases(accessToken: string, owner: string, repo: string) {
    const data = await this.api<
      Array<{
        id: number;
        tag_name: string;
        name: string | null;
        draft: boolean;
        prerelease: boolean;
        html_url: string;
        published_at: string | null;
      }>
    >(accessToken, 'GET', `/repos/${owner}/${repo}/releases?per_page=15`);
    return data.map((r) => ({
      id: r.id,
      tag: r.tag_name,
      name: r.name,
      draft: r.draft,
      prerelease: r.prerelease,
      htmlUrl: r.html_url,
      publishedAt: r.published_at,
    }));
  }

  async listDeployments(accessToken: string, owner: string, repo: string) {
    const data = await this.api<
      Array<{
        id: number;
        environment: string;
        ref: string;
        sha: string;
        description: string | null;
        created_at: string;
      }>
    >(accessToken, 'GET', `/repos/${owner}/${repo}/deployments?per_page=15`);
    return data.map((d) => ({
      id: d.id,
      environment: d.environment,
      ref: d.ref,
      sha: d.sha,
      description: d.description,
      createdAt: d.created_at,
    }));
  }

  // --- Writes ---

  async upsertFile(
    accessToken: string,
    input: {
      owner: string;
      repo: string;
      path: string;
      content: string;
      message: string;
      branch?: string;
      sha?: string;
    },
  ) {
    const data = await this.api<{
      content?: { path?: string; html_url?: string | null };
      commit: { sha: string };
    }>(
      accessToken,
      'PUT',
      `/repos/${input.owner}/${input.repo}/contents/${encodeURIComponent(input.path).replace(/%2F/g, '/')}`,
      {
        message: input.message,
        content: Buffer.from(input.content, 'utf8').toString('base64'),
        branch: input.branch,
        sha: input.sha,
      },
    );
    return {
      contentPath: data.content?.path,
      commitSha: data.commit.sha,
      htmlUrl: data.content?.html_url,
    };
  }

  async createBranch(
    accessToken: string,
    owner: string,
    repo: string,
    branch: string,
    from: string,
  ) {
    const refName = from.startsWith('refs/')
      ? from.replace(/^refs\//, '')
      : `heads/${from}`;
    const ref = await this.api<{ object: { sha: string } }>(
      accessToken,
      'GET',
      `/repos/${owner}/${repo}/git/ref/${refName}`,
    );
    const data = await this.api<{ ref: string; object: { sha: string } }>(
      accessToken,
      'POST',
      `/repos/${owner}/${repo}/git/refs`,
      {
        ref: `refs/heads/${branch}`,
        sha: ref.object.sha,
      },
    );
    return { ref: data.ref, sha: data.object.sha };
  }

  async createPullRequest(
    accessToken: string,
    input: {
      owner: string;
      repo: string;
      title: string;
      head: string;
      base: string;
      body?: string;
      draft?: boolean;
    },
  ) {
    const data = await this.api<{
      number: number;
      html_url: string;
      title: string;
    }>(accessToken, 'POST', `/repos/${input.owner}/${input.repo}/pulls`, {
      title: input.title,
      head: input.head,
      base: input.base,
      body: input.body,
      draft: input.draft,
    });
    return {
      number: data.number,
      htmlUrl: data.html_url,
      title: data.title,
    };
  }

  async commentOnPullRequest(
    accessToken: string,
    owner: string,
    repo: string,
    pullNumber: number,
    body: string,
  ) {
    const data = await this.api<{ id: number; html_url: string }>(
      accessToken,
      'POST',
      `/repos/${owner}/${repo}/issues/${pullNumber}/comments`,
      { body },
    );
    return { id: data.id, htmlUrl: data.html_url };
  }

  async createIssue(
    accessToken: string,
    input: {
      owner: string;
      repo: string;
      title: string;
      body?: string;
      labels?: string[];
      assignees?: string[];
    },
  ) {
    const data = await this.api<{
      number: number;
      html_url: string;
      title: string;
    }>(accessToken, 'POST', `/repos/${input.owner}/${input.repo}/issues`, {
      title: input.title,
      body: input.body,
      labels: input.labels,
      assignees: input.assignees,
    });
    return {
      number: data.number,
      htmlUrl: data.html_url,
      title: data.title,
    };
  }

  async commentOnIssue(
    accessToken: string,
    owner: string,
    repo: string,
    issueNumber: number,
    body: string,
  ) {
    const data = await this.api<{ id: number; html_url: string }>(
      accessToken,
      'POST',
      `/repos/${owner}/${repo}/issues/${issueNumber}/comments`,
      { body },
    );
    return { id: data.id, htmlUrl: data.html_url };
  }

  async updateIssue(
    accessToken: string,
    input: {
      owner: string;
      repo: string;
      issueNumber: number;
      title?: string;
      body?: string;
      state?: 'open' | 'closed';
      labels?: string[];
      assignees?: string[];
    },
  ) {
    const data = await this.api<{
      number: number;
      html_url: string;
      state: string;
      title: string;
    }>(
      accessToken,
      'PATCH',
      `/repos/${input.owner}/${input.repo}/issues/${input.issueNumber}`,
      {
        title: input.title,
        body: input.body,
        state: input.state,
        labels: input.labels,
        assignees: input.assignees,
      },
    );
    return {
      number: data.number,
      htmlUrl: data.html_url,
      state: data.state,
      title: data.title,
    };
  }

  async createDraftRelease(
    accessToken: string,
    input: {
      owner: string;
      repo: string;
      tag: string;
      name?: string;
      body?: string;
      targetCommitish?: string;
    },
  ) {
    const data = await this.api<{
      id: number;
      html_url: string;
      tag_name: string;
    }>(accessToken, 'POST', `/repos/${input.owner}/${input.repo}/releases`, {
      tag_name: input.tag,
      name: input.name,
      body: input.body,
      draft: true,
      target_commitish: input.targetCommitish,
    });
    return { id: data.id, htmlUrl: data.html_url, tag: data.tag_name };
  }

  async createRepo(
    accessToken: string,
    input: {
      name: string;
      description?: string;
      private?: boolean;
      autoInit?: boolean;
    },
  ) {
    try {
      const data = await this.api<{
        full_name: string;
        html_url: string;
        private: boolean;
      }>(accessToken, 'POST', '/user/repos', {
        name: input.name,
        description: input.description,
        private: input.private ?? true,
        auto_init: input.autoInit ?? true,
      });
      if (!data?.full_name || !data?.html_url) {
        throw new Error(
          'GitHub create repo returned no repository URL. Check App permissions and retry.',
        );
      }
      return {
        fullName: data.full_name,
        htmlUrl: data.html_url,
        private: data.private,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/\b403\b/.test(message) || /Resource not accessible/i.test(message)) {
        throw new Error(
          'GitHub refused to create the repository (403). On the GitHub App, enable Repository permissions → Administration: Read and write, then have the user reconnect GitHub in Dashboard → Connectors.',
        );
      }
      throw error;
    }
  }

  async updateRepo(
    accessToken: string,
    input: {
      owner: string;
      repo: string;
      description?: string;
      private?: boolean;
      archived?: boolean;
      homepage?: string;
    },
  ) {
    const data = await this.api<{
      full_name: string;
      private: boolean;
      archived: boolean;
      html_url: string;
    }>(accessToken, 'PATCH', `/repos/${input.owner}/${input.repo}`, {
      description: input.description,
      private: input.private,
      archived: input.archived,
      homepage: input.homepage,
    });
    return {
      fullName: data.full_name,
      private: data.private,
      archived: data.archived,
      htmlUrl: data.html_url,
    };
  }

  async deleteRepo(accessToken: string, owner: string, repo: string) {
    await this.api(accessToken, 'DELETE', `/repos/${owner}/${repo}`);
    return { deleted: true, fullName: `${owner}/${repo}` };
  }

  async deleteFile(
    accessToken: string,
    input: {
      owner: string;
      repo: string;
      path: string;
      message: string;
      sha: string;
      branch?: string;
    },
  ) {
    const data = await this.api<{ commit: { sha: string } }>(
      accessToken,
      'DELETE',
      `/repos/${input.owner}/${input.repo}/contents/${encodeURIComponent(input.path).replace(/%2F/g, '/')}`,
      {
        message: input.message,
        sha: input.sha,
        branch: input.branch,
      },
    );
    return { commitSha: data.commit.sha };
  }

  async deleteBranch(
    accessToken: string,
    owner: string,
    repo: string,
    branch: string,
  ) {
    await this.api(
      accessToken,
      'DELETE',
      `/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,
    );
    return { deleted: true, branch };
  }

  async mergePullRequest(
    accessToken: string,
    input: {
      owner: string;
      repo: string;
      pullNumber: number;
      mergeMethod?: 'merge' | 'squash' | 'rebase';
      commitTitle?: string;
    },
  ) {
    const data = await this.api<{
      merged: boolean;
      sha: string;
      message: string;
    }>(
      accessToken,
      'PUT',
      `/repos/${input.owner}/${input.repo}/pulls/${input.pullNumber}/merge`,
      {
        merge_method: input.mergeMethod ?? 'merge',
        commit_title: input.commitTitle,
      },
    );
    return {
      merged: data.merged,
      sha: data.sha,
      message: data.message,
    };
  }

  async inviteCollaborator(
    accessToken: string,
    owner: string,
    repo: string,
    username: string,
    permission: 'pull' | 'triage' | 'push' | 'maintain' | 'admin' = 'push',
  ) {
    const data = await this.api<{ status?: string }>(
      accessToken,
      'PUT',
      `/repos/${owner}/${repo}/collaborators/${encodeURIComponent(username)}`,
      { permission },
    );
    return { status: data?.status ?? 'invited' };
  }

  async removeCollaborator(
    accessToken: string,
    owner: string,
    repo: string,
    username: string,
  ) {
    await this.api(
      accessToken,
      'DELETE',
      `/repos/${owner}/${repo}/collaborators/${encodeURIComponent(username)}`,
    );
    return { removed: true, username };
  }

  async publishRelease(
    accessToken: string,
    owner: string,
    repo: string,
    releaseId: number,
  ) {
    const data = await this.api<{
      id: number;
      html_url: string;
      tag_name: string;
      draft: boolean;
    }>(accessToken, 'PATCH', `/repos/${owner}/${repo}/releases/${releaseId}`, {
      draft: false,
    });
    return {
      id: data.id,
      htmlUrl: data.html_url,
      tag: data.tag_name,
      draft: data.draft,
    };
  }

  async deleteRelease(
    accessToken: string,
    owner: string,
    repo: string,
    releaseId: number,
  ) {
    await this.api(
      accessToken,
      'DELETE',
      `/repos/${owner}/${repo}/releases/${releaseId}`,
    );
    return { deleted: true, releaseId };
  }

  async dispatchWorkflow(
    accessToken: string,
    input: {
      owner: string;
      repo: string;
      workflowId: string | number;
      ref: string;
      inputs?: Record<string, string>;
    },
  ) {
    await this.api(
      accessToken,
      'POST',
      `/repos/${input.owner}/${input.repo}/actions/workflows/${input.workflowId}/dispatches`,
      {
        ref: input.ref,
        inputs: input.inputs,
      },
    );
    return { dispatched: true, workflowId: input.workflowId, ref: input.ref };
  }
}
