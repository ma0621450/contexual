import { friendlyGithubError } from '../connectors/github-user-error';

/**
 * Turn raw tool execution text into a short user-facing chat confirmation.
 * Never expose model-only "results (live)" / instruction lines.
 */
export function formatApprovalOutcome(input: {
  toolName: string;
  title: string;
  summary: string;
  resultText: string;
  args?: Record<string, unknown>;
}): { userMessage: string; toolDetail: string } {
  const text = input.resultText.trim();
  const args = input.args ?? {};

  // Only celebrate create when the executor actually returned success —
  // toolName alone is not enough (API failures used to look like creates).
  if (/^Repository created\./i.test(text)) {
    const parsed = parseTrailingJson(text);
    const url =
      stringField(parsed, 'htmlUrl') ??
      stringField(parsed, 'html_url') ??
      text.match(/https:\/\/github\.com\/[^\s"'<>]+/)?.[0] ??
      null;
    const fullName =
      stringField(parsed, 'fullName') ??
      stringField(parsed, 'full_name') ??
      (args.owner && args.name
        ? `${String(args.owner)}/${String(args.name)}`
        : args.name
          ? String(args.name)
          : null);
    const visibility =
      parsed && typeof parsed === 'object' && 'private' in parsed
        ? parsed.private
          ? 'private'
          : 'public'
        : args.private === false ||
            args.private === 'false' ||
            args.private === '0'
          ? 'public'
          : 'private';
    const label = fullName ?? 'repository';
    if (!url || !fullName) {
      return {
        userMessage:
          'Repository create returned an incomplete result from GitHub. Check Dashboard → Connectors and retry.',
        toolDetail: 'Create incomplete',
      };
    }
    return {
      userMessage: `Created **${label}** as a ${visibility} repository.\n\n${url}`,
      toolDetail: `Created ${fullName}`,
    };
  }

  if (/^Pull request created\./i.test(text)) {
    const parsed = parseTrailingJson(text);
    const url =
      stringField(parsed, 'htmlUrl') ??
      stringField(parsed, 'html_url') ??
      text.match(/https:\/\/github\.com\/[^\s"'<>]+/)?.[0] ??
      null;
    const number =
      parsed && typeof parsed.number === 'number'
        ? parsed.number
        : text.match(/#(\d+)/)?.[1];
    const first = number
      ? `Opened pull request #${number}`
      : 'Opened the pull request';
    return {
      userMessage: url ? `${first}.\n\n${url}` : `${first}.`,
      toolDetail: first,
    };
  }

  if (/^Pull request merge result\./i.test(text)) {
    return {
      userMessage: 'Merged the pull request.',
      toolDetail: 'Pull request merged',
    };
  }

  if (/^Repository (updated|archived|unarchived|deleted)\./i.test(text)) {
    const parsed = parseTrailingJson(text);
    const url =
      stringField(parsed, 'htmlUrl') ?? stringField(parsed, 'html_url');
    const first = text.split('\n')[0]?.replace(/\.$/, '') ?? input.title;
    return {
      userMessage: url ? `${first}.\n\n${url}` : `${first}.`,
      toolDetail: first,
    };
  }

  if (/successfully/i.test(text) || /^File written successfully/i.test(text)) {
    const first = text.split('\n')[0]?.trim() || input.title;
    const url = text.match(/https?:\/\/[^\s"'<>]+/)?.[0];
    return {
      userMessage: url ? `${first}\n\n${url}` : first,
      toolDetail: first.slice(0, 100),
    };
  }

  // Prefer a short user-facing error over a generic action summary.
  if (
    text &&
    (/failed \(\d{3}\)/i.test(text) ||
      /not accessible/i.test(text) ||
      /GitHub refused/i.test(text) ||
      /GitHub could not/i.test(text) ||
      /already exists/i.test(text) ||
      /is not connected/i.test(text) ||
      /Administration/i.test(text))
  ) {
    const friendly = friendlyGithubError(text, args);
    return {
      userMessage: friendly,
      toolDetail: friendly.slice(0, 100),
    };
  }

  const fallback = input.summary || input.title || 'Action completed';
  return {
    userMessage: fallback,
    toolDetail: fallback.slice(0, 100),
  };
}

function parseTrailingJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    const value = JSON.parse(text.slice(start)) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function stringField(
  obj: Record<string, unknown> | null,
  key: string,
): string | null {
  if (!obj) return null;
  const value = obj[key];
  return typeof value === 'string' && value.trim() ? value : null;
}
