import type { GithubToolName } from './chat-tools';

export type GithubPermissionMap = Record<string, string>;

export type GithubCapabilities = {
  fetchedAt: string;
  permissions: GithubPermissionMap;
  installationIds: number[];
  source: 'live' | 'oauth' | 'fallback';
  probeVersion?: number;
};

export const GITHUB_CAPABILITIES_TTL_MS = 60 * 60 * 1000;
export const GITHUB_CAPABILITIES_PROBE_VERSION = 2;

export function isNotGithubAppInstallationsError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /must authenticate with an access token authorized to a GitHub App/i.test(
    message,
  );
}

/** Read-only tools used when installations are empty or the permissions fetch fails. */
export const GITHUB_FALLBACK_READ_TOOLS: GithubToolName[] = [
  'github_repo_list',
  'github_repo_get',
  'github_file_get',
  'github_file_list',
  'github_branch_list',
  'github_commit_list',
  'github_pr_list',
  'github_pr_get',
  'github_issue_list',
  'github_issue_get',
  'github_actions_list_runs',
];

const ALL_GITHUB_TOOLS: GithubToolName[] = [
  ...GITHUB_FALLBACK_READ_TOOLS,
  'github_repo_create',
  'github_repo_update',
  'github_repo_delete',
  'github_repo_archive',
  'github_file_upsert',
  'github_file_delete',
  'github_branch_create',
  'github_branch_delete',
  'github_pr_create',
  'github_pr_comment',
  'github_pr_merge',
  'github_issue_create',
  'github_issue_comment',
  'github_issue_update',
  'github_actions_dispatch',
  'github_release_list',
  'github_release_create_draft',
  'github_release_publish',
  'github_release_delete',
  'github_deployment_list',
  'github_collaborator_invite',
  'github_collaborator_remove',
];

function rank(level: string | undefined): number {
  switch ((level ?? '').toLowerCase()) {
    case 'admin':
      return 3;
    case 'write':
      return 2;
    case 'read':
      return 1;
    default:
      return 0;
  }
}

/** Highest grant wins per permission key across App installations. */
export function mergeGithubPermissions(
  installations: Array<{ permissions?: GithubPermissionMap | null }>,
): GithubPermissionMap {
  const merged: GithubPermissionMap = {};
  for (const installation of installations) {
    for (const [key, value] of Object.entries(installation.permissions ?? {})) {
      if (rank(value) > rank(merged[key])) {
        merged[key] = value;
      }
    }
  }
  return merged;
}

function hasPerm(
  permissions: GithubPermissionMap,
  key: string,
  min: 'read' | 'write',
): boolean {
  return rank(permissions[key]) >= rank(min);
}

export function fallbackGithubCapabilities(
  fetchedAt = new Date().toISOString(),
): GithubCapabilities {
  return {
    fetchedAt,
    permissions: {},
    installationIds: [],
    source: 'fallback',
    probeVersion: GITHUB_CAPABILITIES_PROBE_VERSION,
  };
}

/** Map classic OAuth App / PAT scopes onto the same permission keys as GitHub Apps. */
export function permissionsFromOAuthScopes(
  scopes: string[],
): GithubPermissionMap {
  const set = new Set(scopes.map((scope) => scope.trim()).filter(Boolean));
  const repoWrite = set.has('repo') || set.has('public_repo');
  const permissions: GithubPermissionMap = {
    metadata: 'read',
  };
  if (repoWrite) {
    permissions.contents = 'write';
    permissions.pull_requests = 'write';
    permissions.issues = 'write';
    permissions.actions = set.has('workflow') || set.has('repo') ? 'write' : 'read';
    permissions.deployments = 'read';
    if (set.has('repo')) {
      permissions.administration = 'write';
    }
  } else {
    permissions.contents = 'read';
    permissions.pull_requests = 'read';
    permissions.issues = 'read';
    permissions.actions = 'read';
  }
  if (set.has('delete_repo')) {
    permissions.delete_repo = 'write';
    permissions.administration = 'write';
  }
  return permissions;
}

export function oauthCapabilitiesFromScopes(
  scopes: string[],
  fetchedAt = new Date().toISOString(),
): GithubCapabilities {
  return {
    fetchedAt,
    permissions: permissionsFromOAuthScopes(scopes),
    installationIds: [],
    source: 'oauth',
    probeVersion: GITHUB_CAPABILITIES_PROBE_VERSION,
  };
}

export function parseGithubCapabilitiesCache(
  config: unknown,
): GithubCapabilities | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return null;
  }
  const raw = (config as { githubCapabilities?: unknown }).githubCapabilities;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as {
    fetchedAt?: unknown;
    permissions?: unknown;
    installationIds?: unknown;
    source?: unknown;
    probeVersion?: unknown;
  };
  if (typeof row.fetchedAt !== 'string' || !row.fetchedAt) return null;
  if (row.probeVersion !== GITHUB_CAPABILITIES_PROBE_VERSION) return null;
  const permissions: GithubPermissionMap = {};
  if (row.permissions && typeof row.permissions === 'object') {
    for (const [key, value] of Object.entries(
      row.permissions as Record<string, unknown>,
    )) {
      if (typeof value === 'string') permissions[key] = value;
    }
  }
  const installationIds = Array.isArray(row.installationIds)
    ? row.installationIds.filter((id): id is number => typeof id === 'number')
    : [];
  const source =
    row.source === 'fallback'
      ? 'fallback'
      : row.source === 'oauth'
        ? 'oauth'
        : 'live';
  return {
    fetchedAt: row.fetchedAt,
    permissions,
    installationIds,
    source,
    probeVersion: GITHUB_CAPABILITIES_PROBE_VERSION,
  };
}

export function isGithubCapabilitiesFresh(
  capabilities: GithubCapabilities,
  now = Date.now(),
): boolean {
  const fetched = Date.parse(capabilities.fetchedAt);
  if (Number.isNaN(fetched)) return false;
  return now - fetched < GITHUB_CAPABILITIES_TTL_MS;
}

/**
 * Map live App or OAuth permissions to the GitHub tools this connection may use.
 * Fallback never includes write, merge, or admin tools.
 */
export function toolsAllowedByPermissions(
  capabilities: GithubCapabilities,
): Set<GithubToolName> {
  if (capabilities.source === 'fallback') {
    return new Set(GITHUB_FALLBACK_READ_TOOLS);
  }

  const allowed = mapPermissionsToTools(capabilities.permissions);
  if (
    capabilities.source === 'oauth' &&
    !capabilities.permissions.delete_repo
  ) {
    allowed.delete('github_repo_delete');
  }
  return allowed;
}

function mapPermissionsToTools(
  permissions: GithubPermissionMap,
): Set<GithubToolName> {
  const allowed = new Set<GithubToolName>();

  if (hasPerm(permissions, 'metadata', 'read')) {
    allowed.add('github_repo_list');
    allowed.add('github_repo_get');
    allowed.add('github_branch_list');
    allowed.add('github_commit_list');
    allowed.add('github_deployment_list');
  }
  if (hasPerm(permissions, 'contents', 'read')) {
    allowed.add('github_file_get');
    allowed.add('github_file_list');
    allowed.add('github_release_list');
    allowed.add('github_commit_list');
    allowed.add('github_branch_list');
  }
  if (hasPerm(permissions, 'contents', 'write')) {
    allowed.add('github_file_upsert');
    allowed.add('github_file_delete');
    allowed.add('github_branch_create');
    allowed.add('github_branch_delete');
    allowed.add('github_release_create_draft');
    allowed.add('github_release_publish');
    allowed.add('github_release_delete');
  }
  if (hasPerm(permissions, 'pull_requests', 'read')) {
    allowed.add('github_pr_list');
    allowed.add('github_pr_get');
  }
  if (hasPerm(permissions, 'pull_requests', 'write')) {
    allowed.add('github_pr_create');
    allowed.add('github_pr_comment');
    allowed.add('github_pr_merge');
  }
  if (hasPerm(permissions, 'issues', 'read')) {
    allowed.add('github_issue_list');
    allowed.add('github_issue_get');
  }
  if (hasPerm(permissions, 'issues', 'write')) {
    allowed.add('github_issue_create');
    allowed.add('github_issue_comment');
    allowed.add('github_issue_update');
  }
  if (hasPerm(permissions, 'actions', 'read')) {
    allowed.add('github_actions_list_runs');
  }
  if (hasPerm(permissions, 'actions', 'write')) {
    allowed.add('github_actions_dispatch');
  }
  if (hasPerm(permissions, 'deployments', 'read')) {
    allowed.add('github_deployment_list');
  }
  if (hasPerm(permissions, 'administration', 'write')) {
    allowed.add('github_repo_create');
    allowed.add('github_repo_update');
    allowed.add('github_repo_delete');
    allowed.add('github_repo_archive');
    allowed.add('github_collaborator_invite');
    allowed.add('github_collaborator_remove');
  }

  return allowed;
}

export function githubToolPermissionGap(
  tool: GithubToolName,
): string {
  if (
    tool === 'github_repo_create' ||
    tool === 'github_repo_update' ||
    tool === 'github_repo_delete' ||
    tool === 'github_repo_archive' ||
    tool === 'github_collaborator_invite' ||
    tool === 'github_collaborator_remove'
  ) {
    return 'On the GitHub App, enable Repository permissions → Administration: Read and write, then have the user reconnect GitHub in Dashboard → Connectors.';
  }
  if (
    tool === 'github_file_upsert' ||
    tool === 'github_file_delete' ||
    tool === 'github_branch_create' ||
    tool === 'github_branch_delete' ||
    tool.startsWith('github_release_')
  ) {
    return 'On the GitHub App, enable Repository permissions → Contents: Read and write, then have the user reconnect GitHub in Dashboard → Connectors.';
  }
  if (tool.startsWith('github_pr_')) {
    return 'Grant Pull requests write access (GitHub App) or the repo OAuth scope, then reconnect GitHub in Dashboard → Connectors. Administration is not required to create or merge pull requests.';
  }
  if (tool.startsWith('github_issue_')) {
    return 'On the GitHub App, enable Repository permissions → Issues, then have the user reconnect GitHub in Dashboard → Connectors.';
  }
  if (tool.startsWith('github_actions_')) {
    return 'On the GitHub App, enable Repository permissions → Actions, then have the user reconnect GitHub in Dashboard → Connectors.';
  }
  return 'Check GitHub App repository permissions and reconnect GitHub in Dashboard → Connectors.';
}

export function githubCapabilityInventoryText(
  allowed: ReadonlySet<string>,
  capabilities: GithubCapabilities,
): string {
  const available = ALL_GITHUB_TOOLS.filter((name) => allowed.has(name));
  const unavailable = ALL_GITHUB_TOOLS.filter((name) => !allowed.has(name));
  const deleteAllowed = allowed.has('github_repo_delete');
  const createAllowed = allowed.has('github_repo_create');

  const lines = [
    'GitHub is connected for this user (live API — personal OAuth).',
    `Available tools for this App install: ${available.join(', ') || '(none)'}.`,
    capabilities.source === 'fallback'
      ? 'GitHub permissions could not be loaded; only a safe read-only subset is enabled. Do not claim write, create, merge, or delete operations.'
      : capabilities.source === 'oauth'
        ? 'GitHub is connected with a classic OAuth token (not a GitHub App installation). Use the available tool list; merge a branch by creating a pull request then merging it after approval. Do not tell the user to enable GitHub App Administration for PR merge.'
        : '',
    deleteAllowed
      ? 'Delete capability: github_repo_delete is available and uses the in-UI approval modal. NEVER say repository deletion is unsupported, unavailable, or that the user must use GitHub Settings → Danger Zone.'
      : 'Delete capability: github_repo_delete is not granted. Tell the user repository deletion is unavailable until delete permission is granted (GitHub App Administration: Read and write, or OAuth delete_repo) and they reconnect GitHub in Dashboard → Connectors.',
    createAllowed
      ? 'Create capability: github_repo_create is available (may require approval).'
      : 'Create capability: github_repo_create is not granted. Tell the user repository creation is unavailable until Administration/repo-create permission is granted and they reconnect.',
    allowed.has('github_pr_merge')
      ? 'Merge capability: github_pr_create and github_pr_merge are available. To land a branch on main, create a PR from that branch into main, then merge after UI approval. Administration is not required for this. Never tell the user a PR was created, merged, or waiting for approval unless a live tool result says so.'
      : '',
    unavailable.length
      ? `Unavailable for this App install: ${unavailable.join(', ')}.`
      : '',
    'If the user asks about their repositories and no GitHub results appear below, tools should have already run — never claim GitHub is unavailable or ask for a username/profile URL.',
    'When GitHub results (live) include repository details, root files, or file contents, treat those as the source of truth and analyze them directly — do not say file-level results were missing.',
    'If Repository created / File written successfully / Repository deleted / Awaiting your approval appears below, report that outcome — do not say the write/delete failed or is unsupported.',
    'Never claim a GitHub operation succeeded unless a live tool result confirms it. Only call tools that appear in the available list for this install.',
  ];
  return lines.filter(Boolean).join(' ');
}

export function githubPermissionDeniedMessage(tool: string): string {
  const gap = isGithubToolNameLoose(tool)
    ? githubToolPermissionGap(tool)
    : 'Check GitHub App repository permissions and reconnect GitHub in Dashboard → Connectors.';
  return `This GitHub tool is not granted by your GitHub App install (${tool}). ${gap}`;
}

function isGithubToolNameLoose(name: string): name is GithubToolName {
  return (ALL_GITHUB_TOOLS as string[]).includes(name);
}
