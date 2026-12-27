import {
  fallbackGithubCapabilities,
  githubCapabilityInventoryText,
  isNotGithubAppInstallationsError,
  mergeGithubPermissions,
  oauthCapabilitiesFromScopes,
  parseGithubCapabilitiesCache,
  toolsAllowedByPermissions,
} from './github-capabilities';

describe('github capabilities mapping', () => {
  it('maps a read-only App to reads and omits create/delete', () => {
    const allowed = toolsAllowedByPermissions({
      fetchedAt: new Date().toISOString(),
      permissions: {
        metadata: 'read',
        contents: 'read',
        issues: 'read',
        pull_requests: 'read',
        actions: 'read',
      },
      installationIds: [1],
      source: 'live',
    });
    expect(allowed.has('github_repo_list')).toBe(true);
    expect(allowed.has('github_file_get')).toBe(true);
    expect(allowed.has('github_pr_list')).toBe(true);
    expect(allowed.has('github_repo_create')).toBe(false);
    expect(allowed.has('github_repo_delete')).toBe(false);
    expect(allowed.has('github_file_upsert')).toBe(false);
    expect(allowed.has('github_pr_merge')).toBe(false);
  });

  it('includes admin and write tools when those grants exist', () => {
    const allowed = toolsAllowedByPermissions({
      fetchedAt: new Date().toISOString(),
      permissions: {
        metadata: 'read',
        contents: 'write',
        issues: 'write',
        pull_requests: 'write',
        actions: 'write',
        administration: 'write',
      },
      installationIds: [1],
      source: 'live',
    });
    expect(allowed.has('github_repo_create')).toBe(true);
    expect(allowed.has('github_repo_delete')).toBe(true);
    expect(allowed.has('github_file_upsert')).toBe(true);
    expect(allowed.has('github_pr_merge')).toBe(true);
    expect(allowed.has('github_collaborator_invite')).toBe(true);
  });

  it('never claims admin tools on fallback', () => {
    const allowed = toolsAllowedByPermissions(fallbackGithubCapabilities());
    expect(allowed.has('github_repo_list')).toBe(true);
    expect(allowed.has('github_repo_create')).toBe(false);
    expect(allowed.has('github_repo_delete')).toBe(false);
  });

  it('maps classic OAuth repo scope to PR merge without requiring App Administration', () => {
    const allowed = toolsAllowedByPermissions(
      oauthCapabilitiesFromScopes(['read:user', 'user:email', 'repo']),
    );
    expect(allowed.has('github_pr_create')).toBe(true);
    expect(allowed.has('github_pr_merge')).toBe(true);
    expect(allowed.has('github_file_upsert')).toBe(true);
    expect(allowed.has('github_repo_create')).toBe(true);
    expect(allowed.has('github_repo_delete')).toBe(false);
  });

  it('enables repo delete for OAuth tokens that include delete_repo', () => {
    const allowed = toolsAllowedByPermissions(
      oauthCapabilitiesFromScopes(['repo', 'delete_repo']),
    );
    expect(allowed.has('github_repo_delete')).toBe(true);
  });

  it('merges the highest grant across installations', () => {
    const merged = mergeGithubPermissions([
      { permissions: { contents: 'read', administration: 'read' } },
      { permissions: { contents: 'write', issues: 'read' } },
    ]);
    expect(merged.contents).toBe('write');
    expect(merged.administration).toBe('read');
    expect(merged.issues).toBe('read');
  });

  it('inventory text matches whether delete is allowed', () => {
    const readOnly = toolsAllowedByPermissions({
      fetchedAt: new Date().toISOString(),
      permissions: { metadata: 'read', contents: 'read' },
      installationIds: [1],
      source: 'live',
    });
    const readOnlyText = githubCapabilityInventoryText(readOnly, {
      fetchedAt: new Date().toISOString(),
      permissions: { metadata: 'read', contents: 'read' },
      installationIds: [1],
      source: 'live',
    });
    expect(readOnlyText).toContain('github_repo_delete is not granted');
    expect(readOnlyText).not.toContain('github_repo_delete is available');

    const admin = toolsAllowedByPermissions({
      fetchedAt: new Date().toISOString(),
      permissions: { metadata: 'read', administration: 'write' },
      installationIds: [1],
      source: 'live',
    });
    const adminText = githubCapabilityInventoryText(admin, {
      fetchedAt: new Date().toISOString(),
      permissions: { metadata: 'read', administration: 'write' },
      installationIds: [1],
      source: 'live',
    });
    expect(adminText).toContain('github_repo_delete is available');
  });

  it('detects the non-App installations 403', () => {
    expect(
      isNotGithubAppInstallationsError(
        new Error(
          'GitHub API GET /user/installations failed (403): You must authenticate with an access token authorized to a GitHub App in order to list installations',
        ),
      ),
    ).toBe(true);
  });

  it('ignores stale capability caches from the previous probe version', () => {
    expect(
      parseGithubCapabilitiesCache({
        githubCapabilities: {
          fetchedAt: new Date().toISOString(),
          permissions: {},
          installationIds: [],
          source: 'fallback',
        },
      }),
    ).toBeNull();
  });
});
