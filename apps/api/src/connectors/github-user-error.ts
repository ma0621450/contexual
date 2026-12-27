type GithubErrorBody = {
  message?: string;
  errors?: Array<{
    message?: string;
    field?: string;
    code?: string;
    resource?: string;
  }>;
};

/** Turn raw GitHub adapter errors into short copy suitable for chat and approvals. */
export function friendlyGithubError(
  raw: string,
  args: Record<string, unknown> = {},
): string {
  const text = raw.trim();
  if (!text) return 'GitHub could not complete this action. Try again.';

  const body = parseGithubErrorBody(text);
  const details = [
    body?.message,
    ...(body?.errors ?? []).map((item) => item.message),
  ]
    .filter((item): item is string => Boolean(item?.trim()))
    .join(' ');
  const haystack = `${text} ${details}`.toLowerCase();
  const repoName =
    typeof args.name === 'string' && args.name.trim()
      ? args.name.trim()
      : typeof args.repo === 'string' && args.repo.trim()
        ? args.repo.trim()
        : null;

  if (/name already exists on this account/.test(haystack)) {
    return repoName
      ? `A repository named ${repoName} already exists on this GitHub account.`
      : 'A repository with that name already exists on this GitHub account.';
  }
  if (/pull request already exists/.test(haystack)) {
    return 'A pull request for that branch already exists.';
  }
  if (
    /"field"\s*:\s*"head"/.test(text) ||
    /head.*invalid/.test(haystack)
  ) {
    return 'GitHub could not open that pull request because the branch was not found.';
  }
  if (/no commits between/.test(haystack)) {
    return 'Those branches have no differing commits, so GitHub could not open a pull request.';
  }
  if (
    /failed \(401\)/.test(text) ||
    /bad credentials/.test(haystack)
  ) {
    return 'GitHub authorization expired. Reconnect GitHub in Dashboard → Connectors.';
  }
  if (
    /failed \(403\)/.test(text) ||
    /not accessible/.test(haystack) ||
    /resource not accessible/.test(haystack)
  ) {
    return 'GitHub refused this action. Check the connected account permissions, then reconnect GitHub if needed.';
  }
  if (/failed \(404\)/.test(text) || /not found/.test(haystack)) {
    return 'GitHub could not find that repository or resource.';
  }
  if (/failed \(422\)/.test(text)) {
    return 'GitHub could not complete this action. Check the repository details and try again.';
  }
  if (/is not connected/.test(haystack)) {
    return 'GitHub is not connected. Open Dashboard → Connectors and connect GitHub.';
  }
  if (/GitHub API /i.test(text) || /documentation_url/.test(text)) {
    return 'GitHub could not complete this action. Try again or reconnect GitHub in Dashboard → Connectors.';
  }
  return text;
}

function parseGithubErrorBody(text: string): GithubErrorBody | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    const value = JSON.parse(text.slice(start)) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as GithubErrorBody)
      : null;
  } catch {
    return null;
  }
}
