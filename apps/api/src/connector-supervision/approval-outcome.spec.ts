import { formatApprovalOutcome } from './approval-outcome';

describe('formatApprovalOutcome', () => {
  it('formats github repo create with URL', () => {
    const result = formatApprovalOutcome({
      toolName: 'github_repo_create',
      title: 'Create repository',
      summary: 'Create repository MytestGithub',
      resultText: `Repository created.\n${JSON.stringify({
        fullName: 'acme/MytestGithub',
        htmlUrl: 'https://github.com/acme/MytestGithub',
        private: false,
      })}`,
      args: { name: 'MytestGithub', private: 'false' },
    });

    expect(result.toolDetail).toBe('Created acme/MytestGithub');
    expect(result.userMessage).toContain('**acme/MytestGithub**');
    expect(result.userMessage).toContain('public');
    expect(result.userMessage).toContain(
      'https://github.com/acme/MytestGithub',
    );
  });

  it('does not treat GitHub API failures as successful creates', () => {
    const result = formatApprovalOutcome({
      toolName: 'github_repo_create',
      title: 'Create repository',
      summary: 'Create repository MytestGithub',
      resultText:
        'GitHub API POST /user/repos failed (403): Resource not accessible by integration',
      args: { name: 'MytestGithub', private: 'true' },
    });

    expect(result.userMessage).not.toMatch(/Created \*\*MytestGithub\*\*/i);
    expect(result.userMessage).not.toMatch(/GitHub API|documentation_url/i);
    expect(result.userMessage).toMatch(/refused|permissions|reconnect/i);
  });

  it('does not leak source-of-truth instruction lines', () => {
    const result = formatApprovalOutcome({
      toolName: 'github_repo_list',
      title: 'List repositories',
      summary: 'List repositories',
      resultText:
        'GitHub results (live) — 2 repositories.\nUse these as the source of truth.',
    });

    expect(result.userMessage).not.toMatch(/source of truth/i);
    expect(result.userMessage).not.toMatch(/\(live\)/i);
  });

  it('formats github pull request create with URL', () => {
    const result = formatApprovalOutcome({
      toolName: 'github_pr_create',
      title: 'Create pull request',
      summary: 'Open PR',
      resultText: `Pull request created.\n${JSON.stringify({
        number: 4,
        htmlUrl: 'https://github.com/acme/app/pull/4',
        title: 'Merge docs into main',
      })}`,
    });
    expect(result.userMessage).toContain('#4');
    expect(result.userMessage).toContain('https://github.com/acme/app/pull/4');
  });
});
