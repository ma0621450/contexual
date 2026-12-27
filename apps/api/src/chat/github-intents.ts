/**
 * NL heuristics for when the agent should call GitHub live tools without waiting
 * for the model (and to steer the tool-loop system prompt).
 */

const OWNER_REPO_RE = /\b([a-zA-Z0-9][a-zA-Z0-9_-]*)\/([a-zA-Z0-9._-]+)\b/;

/** Common file extensions — never treat these as a GitHub repo name. */
const FILE_EXT_RE =
  /\.(json|md|txt|ts|tsx|js|jsx|mjs|cjs|py|yml|yaml|toml|lock|css|scss|html|xml|svg|env|sh|bash|zsh|rs|go|java|kt|rb|php|cs|sql|csv|pdf|png|jpg|jpeg|gif|webp|ico|map|wasm|gradle|properties|ini|cfg|conf)$/i;

export function isGithubRepoListIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (isGithubDeterministicMutationIntent(query)) {
    // Pure writes shouldn't trigger a list/deep-read path.
    return false;
  }
  if (
    /\b(pull request|pull requests|\bprs?\b|issue|issues|workflow|actions?|release|branch|commit|file content|readme)\b/.test(
      q,
    ) &&
    !/\b(repositor(?:y|ies)|repos?|projects?|codebase)\b/.test(q)
  ) {
    // Specific non-list intents handled elsewhere; still allow if they ask for "my repos".
  }
  return (
    /\b(my|our|the)\s+(github\s+)?(repositor(?:y|ies)|repos?|projects?)\b/.test(
      q,
    ) ||
    /\b(list|show|get|fetch|inspect|evaluate|rank|compare|review|analyze|analyse)\b[\s\S]{0,40}\b(repositor(?:y|ies)|repos?|projects?)\b/.test(
      q,
    ) ||
    /\b(repositor(?:y|ies)|repos?)\b[\s\S]{0,40}\b(list|show|connected|github)\b/.test(
      q,
    ) ||
    (/\bgithub\b/.test(q) &&
      /\b(repositor(?:y|ies)|repos?|projects?|codebases?)\b/.test(q) &&
      !/\b(create|make|new)\b/.test(q)) ||
    /\bconnected\s+github\b/.test(q) ||
    /\bgithub_repo_list\b/i.test(query)
  );
}

/** Deep dive into one or more repos (structure, deps, complexity, code). */
export function isGithubRepoInspectIntent(query: string): boolean {
  if (isGithubDeterministicMutationIntent(query)) return false;
  const q = query.toLowerCase();
  if (extractGithubOwnerRepo(query)) {
    return (
      /\b(inspect|analyze|analyse|review|look\s+at|dig\s+into|open|explore|structure|architect|complex|sophisticat|dependenc|codebase|readme|package\.json|source|files?|folder|how\s+(is|does)|what\s+(is|does)|rank|evaluate|compare)\b/.test(
        q,
      ) || /\b(repo|repository|github|project)\b/.test(q)
    );
  }
  const githubish =
    /\b(github|repositor(?:y|ies)|repos?|codebases?|projects?)\b/.test(q) ||
    Boolean(extractGithubOwnerRepo(query));

  return (
    /\b(inspect|analyze|analyse|dig\s+into|look\s+at|explore|open)\b[\s\S]{0,60}\b(repo|repository|project|codebase|[a-z0-9_.-]+\/[a-z0-9_.-]+)\b/.test(
      q,
    ) ||
    // "inspect Q-Flow" / "analyze my-app" (often a follow-up after a repo list)
    /\b(inspect|analyze|analyse|dig\s+into|look\s+at|explore)\b\s+[`"']?[a-z0-9][a-z0-9_.-]{1,80}/.test(
      q,
    ) ||
    (githubish &&
      /\b(structure|architect(?:ure)?|complex(?:ity)?|sophisticat\w*|dependenc(?:y|ies)|tech\s*stack|framework|entry\s*points?)\b/.test(
        q,
      )) ||
    /\b(rank|evaluate|compare|review)\b[\s\S]{0,40}\b(repositor(?:y|ies)|repos?|projects?|codebases?)\b/.test(
      q,
    ) ||
    (githubish && /\bmost\s+(complex|sophisticated|advanced)\b/.test(q)) ||
    /\bgithub_repo_get\b/i.test(query) ||
    /\bgithub_file_(list|get)\b/i.test(query)
  );
}

export function isGithubRepoGetIntent(query: string): boolean {
  if (isGithubDeterministicMutationIntent(query)) return false;
  const q = query.toLowerCase();
  if (extractGithubOwnerRepo(query) && /\b(repo|repository|github)\b/.test(q)) {
    return true;
  }
  return (
    /\b(details?|info|about|inspect|look\s+at)\b[\s\S]{0,40}\b(repo|repository)\b/.test(
      q,
    ) && !isGithubRepoListIntent(query)
  );
}

export function isGithubRepoCreateIntent(query: string): boolean {
  const q = query.toLowerCase();
  const githubish =
    /\bgithub\b/.test(q) || /\b(repositor(?:y|ies)|repos?)\b/.test(q);
  if (!githubish) return false;
  return (
    /\b(create|make)\b[\s\S]{0,50}\b(new\s+)?(private\s+|public\s+)?(repositor(?:y|ies)|repos?)\b/.test(
      q,
    ) ||
    /\b(new\s+)(private\s+|public\s+)?(repositor(?:y|ies)|repos?)\b[\s\S]{0,40}\bnamed\b/.test(
      q,
    ) ||
    /\bgithub_repo_create\b/i.test(query)
  );
}

export function isGithubFileWriteIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (/\bgithub_file_upsert\b/i.test(query)) return true;
  if (isGithubRepoCreateIntent(query) && /\b(add|write|commit|files?|readme)\b/.test(q)) {
    return true;
  }
  const githubish =
    /\bgithub\b/.test(q) ||
    /\b(repositor(?:y|ies)|repos?)\b/.test(q) ||
    Boolean(extractGithubOwnerRepo(query));
  if (!githubish) return false;
  return (
    /\b(add|write|commit|upsert|create|update)\b[\s\S]{0,80}\b(files?|readme|\.md|\.txt|\.json|file contents?)\b/.test(
      q,
    ) ||
    /\bcommit message\b/.test(q)
  );
}

export function isGithubRepoUpdateIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (/\bgithub_repo_update\b/i.test(query)) return true;
  if (!/\b(github|repositor(?:y|ies)|repos?)\b/.test(q)) return false;
  return (
    /\b(update|edit|rename|change)\b[\s\S]{0,40}\b(repositor(?:y|ies)|repos?|description|visibility)\b/.test(
      q,
    ) && !isGithubRepoCreateIntent(query)
  );
}

export function isGithubRepoDeleteIntent(query: string): boolean {
  const q = query.toLowerCase();
  if (/\bgithub_repo_delete\b/i.test(query)) return true;
  if (!/\b(github|repositor(?:y|ies)|repos?)\b/.test(q)) return false;
  return /\b(delet(?:e|es|ed|ing)|remove|removing|destroy)\b[\s\S]{0,40}\b(repositor(?:y|ies)|repos?)\b/.test(
    q,
  );
}

export function recentHasGithubRepoContext(recentText: string): boolean {
  if (!recentText.trim()) return false;
  return (
    /\b(github|repositor(?:y|ies)|repos?)\b/i.test(recentText) ||
    /github\.com\//i.test(recentText) ||
    Boolean(extractGithubCreateRepoName(recentText))
  );
}

/** Follow-ups like "please delete it" after a GitHub repo was already identified. */
export function isGithubRepoDeleteFollowUp(
  query: string,
  recentText = '',
): boolean {
  if (isGithubRepoDeleteIntent(query)) return false;
  if (!recentHasGithubRepoContext(recentText)) return false;
  const q = query.trim().toLowerCase();
  if (!q) return false;
  if (/\b(drive|docs?|documents?|gmail|calendar|file|folder)\b/.test(q)) {
    return false;
  }
  return (
    /\b(delet(?:e|es|ed|ing)|remove|removing|destroy)\b/.test(q) &&
    (q.length <= 80 || /\b(this|that|it|repo|repository)\b/.test(q))
  );
}

export function isGithubRepoDeleteTurn(
  query: string,
  recentText = '',
): boolean {
  return (
    isGithubRepoDeleteIntent(query) ||
    isGithubRepoDeleteFollowUp(query, recentText)
  );
}

export function isGithubPrCreateIntent(query: string): boolean {
  if (/\bgithub_pr_create\b/i.test(query)) return true;
  const q = query.toLowerCase();
  return (
    /\b(create|open|make|file)\b[\s\S]{0,50}\b(pull request|\bprs?\b)\b/.test(
      q,
    ) || /\b(pull request|\bprs?\b)\b[\s\S]{0,40}\b(create|open|make)\b/.test(q)
  );
}

export function isGithubPrMergeIntent(query: string): boolean {
  if (/\bgithub_pr_merge\b/i.test(query)) return true;
  const q = query.toLowerCase();
  if (
    /\bmerge\b[\s\S]{0,50}\b(pull request|\bprs?\b|#\d+)\b/.test(q) ||
    /\b(pull request|\bprs?\b)\b[\s\S]{0,40}\bmerge\b/.test(q)
  ) {
    return true;
  }
  // "push/land/merge this branch into main"
  if (
    /\b(merge|land|ship|push|pushed)\b[\s\S]{0,80}\b(into|to|onto)\s+(main|master)\b/.test(
      q,
    )
  ) {
    return true;
  }
  return (
    /\bbranch\b/.test(q) &&
    /\b(into|to|onto)\s+(main|master)\b/.test(q) &&
    /\b(merge|land|ship|push|pushed|want|code)\b/.test(q)
  );
}

/** Open a PR and/or merge a branch — skip the native tool loop for these. */
export function isGithubPrLandIntent(query: string): boolean {
  return isGithubPrCreateIntent(query) || isGithubPrMergeIntent(query);
}

export function isGithubPrLandFollowUp(
  query: string,
  recentText = '',
): boolean {
  if (isGithubPrLandIntent(query)) return false;
  if (!recentText.trim() || !isGithubPrLandIntent(recentText)) return false;
  const q = query.trim().toLowerCase();
  if (!q || q.length > 80) return false;
  return (
    /^(yes|yep|ok|okay|sure|please|do it|go ahead|merge( it)?|retry|try again)\b/.test(
      q,
    ) || /\b(do it|merge it|go ahead|try again|open (the )?pr)\b/.test(q)
  );
}

export function isGithubPrLandTurn(query: string, recentText = ''): boolean {
  return (
    isGithubPrLandIntent(query) || isGithubPrLandFollowUp(query, recentText)
  );
}

/** Mutations that should skip the native tool loop and run ensure helpers. */
export function isGithubDeterministicMutationIntent(query: string): boolean {
  return (
    isGithubRepoCreateIntent(query) ||
    isGithubFileWriteIntent(query) ||
    isGithubRepoDeleteIntent(query) ||
    isGithubRepoUpdateIntent(query) ||
    isGithubPrLandIntent(query)
  );
}

export function extractGithubRepoNameFromContext(
  text: string,
): string | null {
  const url = extractGithubOwnerRepo(text);
  if (url) return url.repo;
  const named =
    extractGithubCreateRepoName(text) ||
    text.match(/\bName:\s*[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*)/i)?.[1] ||
    text.match(
      /\brepositor(?:y|ies)\s+named\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*)/i,
    )?.[1] ||
    null;
  return named && isPlausibleGithubRepoName(named) ? named : null;
}

/** Clear GitHub read intents that should always hit live tools. */
export function isGithubDeterministicReadIntent(query: string): boolean {
  if (isGithubDeterministicMutationIntent(query)) return false;
  return (
    isGithubRepoListIntent(query) ||
    isGithubRepoInspectIntent(query) ||
    isGithubRepoGetIntent(query) ||
    /\bgithub_repo_list\b/i.test(query)
  );
}

export function shouldSkipLibrarySearchForGithub(query: string): boolean {
  return (
    isGithubDeterministicReadIntent(query) ||
    isGithubDeterministicMutationIntent(query) ||
    /\bgithub\b/i.test(query)
  );
}

export function looksLikeGithubFilePathSegment(segment: string): boolean {
  return FILE_EXT_RE.test(segment);
}

/** Extract owner/repo from free text when present. */
export function extractGithubOwnerRepo(
  query: string,
): { owner: string; repo: string } | null {
  const url =
    query.match(
      /github\.com\/([a-zA-Z0-9][a-zA-Z0-9_-]*)\/([a-zA-Z0-9._-]+)/,
    ) ?? null;
  if (url?.[1] && url[2]) {
    const repo = url[2].replace(/\.git$/, '');
    if (!looksLikeGithubFilePathSegment(repo)) {
      return { owner: url[1], repo };
    }
  }

  // Prefer explicit owner/repo near github/repo cues; skip file paths like notes/smoke.json
  const matches = [...query.matchAll(new RegExp(OWNER_REPO_RE.source, 'g'))];
  for (const slash of matches) {
    const owner = slash[1];
    const repo = slash[2]?.replace(/\.git$/, '');
    if (!owner || !repo || repo.length < 2) continue;
    if (owner.includes('.')) continue;
    if (looksLikeGithubFilePathSegment(repo)) continue;
    if (looksLikeGithubFilePathSegment(owner)) continue;
    // Require github/repo cue in the query so random a/b paths don't match.
    if (/\bgithub\b/i.test(query) || /\brepo(sitory)?\b/i.test(query)) {
      return { owner, repo };
    }
  }
  return null;
}

export function extractGithubCreateRepoName(query: string): string | null {
  const patterns = [
    /\bnamed\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*)[`"']?/i,
    /\bcalled\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*)[`"']?/i,
    /\b(?:create|make)\s+(?:a\s+)?(?:new\s+)?(?:private\s+|public\s+)?(?:repository|repo)\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*)/i,
  ];
  for (const re of patterns) {
    const m = query.match(re);
    if (m?.[1] && !/^(private|public|new|a|the|repository|repo)$/i.test(m[1])) {
      return m[1];
    }
  }
  return null;
}

const GITHUB_REPO_NAME_STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'my',
  'this',
  'that',
  'it',
  'new',
  'private',
  'public',
  'github',
  'repo',
  'repos',
  'repository',
  'repositories',
  'please',
  'permanently',
  'named',
  'called',
  'on',
  'from',
  'with',
  'for',
  'to',
  'of',
  'and',
  'or',
  'via',
  'into',
  'using',
  'confirm',
  'yes',
  'no',
  'i',
  'me',
  'we',
  'us',
  'you',
  'he',
  'she',
  'they',
  'them',
  'can',
  'could',
  'would',
  'should',
  'shall',
  'will',
  'do',
  'does',
  'did',
  'just',
]);

function isPlausibleGithubRepoName(name: string): boolean {
  if (!name || name.length < 2 || name.length > 100) return false;
  if (GITHUB_REPO_NAME_STOPWORDS.has(name.toLowerCase())) return false;
  if (looksLikeGithubFilePathSegment(name)) return false;
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name);
}

/**
 * Bare repo name from delete prompts like "MytestGithub remove this repo",
 * "delete the MytestGithub repository", or "delete the repo … named X".
 */
export function extractGithubDeleteRepoName(query: string): string | null {
  // Prefer explicit "named/called X" before looser delete-adjacent captures
  // (otherwise "delete the repo on github …" wrongly captures "on").
  const named =
    query.match(/\bnamed\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*)[`"']?/i)?.[1] ||
    query.match(/\bcalled\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*)[`"']?/i)?.[1] ||
    extractGithubCreateRepoName(query);
  if (named && isPlausibleGithubRepoName(named)) return named;

  const patterns = [
    /\b(?:delete|remove|destroy|removing)\s+(?:the\s+)?(?:github\s+)?(?:repositor(?:y|ies)|repos?)\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*)/i,
    /\b(?:delete|remove|destroy|removing)\s+(?:the\s+)?[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*)[`"']?\s+(?:github\s+)?(?:repositor(?:y|ies)|repos?)\b/i,
    /\b[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*)[`"']?\s+(?:delete|remove|destroy|removing)\b[\s\S]{0,24}\b(?:repositor(?:y|ies)|repos?)\b/i,
    /^[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]{1,80})[`"']?\s+(?:delete|remove|destroy|removing)\b/i,
  ];
  for (const re of patterns) {
    const m = query.match(re);
    if (m?.[1] && isPlausibleGithubRepoName(m[1])) return m[1];
  }
  return null;
}

/** Match a bare repo name against live list / conversation context. */
export function resolveGithubRepoByName(
  name: string,
  contextText: string,
): { owner: string; repo: string } | null {
  const needle = name.trim().toLowerCase();
  if (!needle) return null;
  const listed = parseGithubFullNamesFromContext(contextText);
  const exact = listed.find((item) => item.repo.toLowerCase() === needle);
  if (exact) return { owner: exact.owner, repo: exact.repo };
  const full = listed.find(
    (item) => item.fullName.toLowerCase() === needle,
  );
  if (full) return { owner: full.owner, repo: full.repo };
  return null;
}

export function extractGithubCreateRepoDescription(query: string): string | null {
  const m =
    query.match(/\bdescription\s+["']([^"']+)["']/i) ||
    query.match(/\bdescription\s+[“”]([^”]+)[“”]/i);
  return m?.[1]?.trim() || null;
}

export function extractGithubCreateRepoPrivate(query: string): boolean {
  const q = query.toLowerCase();
  if (/\bpublic\b/.test(q) && !/\bprivate\b/.test(q)) return false;
  return true;
}

const BRANCH_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,200}$/;
const BRANCH_STOPWORDS = new Set([
  'main',
  'master',
  'head',
  'base',
  'github',
  'branch',
  'repo',
  'repository',
  'this',
  'that',
  'the',
  'my',
  'code',
  'to',
  'into',
  'onto',
  'from',
  'on',
  'a',
  'an',
  'and',
  'or',
  'for',
  'with',
  'push',
  'pushed',
  'merge',
  'merged',
]);

function isPlausibleGithubBranch(name: string, query: string): boolean {
  if (!name || !BRANCH_NAME_RE.test(name)) return false;
  if (BRANCH_STOPWORDS.has(name.toLowerCase())) return false;
  if (/github\.com/i.test(name)) return false;
  const ownerRepo = extractGithubOwnerRepo(query);
  if (
    ownerRepo &&
    name.toLowerCase() === `${ownerRepo.owner}/${ownerRepo.repo}`.toLowerCase()
  ) {
    return false;
  }
  return true;
}

function collectGithubHeadBranchCandidates(query: string): string[] {
  const patterns = [
    /\bhas\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._/-]*)[`"']?\s+branch\b/gi,
    /\bhas\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9._/-]+)[`"']?/gi,
    /\bbranch\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._/-]*)/gi,
    /\bfrom\s+[`"']?([a-zA-Z0-9][a-zA-Z0-9._/-]*)[`"']?\s+(?:into|to|onto)\b/gi,
    /\b([a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9._/-]+)\b/g,
  ];
  const found: string[] = [];
  for (const re of patterns) {
    for (const match of query.matchAll(re)) {
      const candidate = match[1];
      if (
        candidate &&
        isPlausibleGithubBranch(candidate, query) &&
        !found.some((item) => item.toLowerCase() === candidate.toLowerCase())
      ) {
        found.push(candidate);
      }
    }
  }
  return found;
}

/** Head branch for PR create/merge prompts such as docs/update-readme. */
export function extractGithubHeadBranch(query: string): string | null {
  const candidates = collectGithubHeadBranchCandidates(query);
  return (
    candidates.find((name) => name.includes('/')) ?? candidates[0] ?? null
  );
}

export function parseGithubBranchNamesFromContext(text: string): string[] {
  const names: string[] = [];
  const re = /(?:^|\n)-\s+([a-zA-Z0-9][a-zA-Z0-9._/-]*)\s+\(/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const name = match[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

/** Prefer a live branch name over a guessed token such as "to". */
export function resolveGithubHeadBranch(
  extracted: string | null,
  corpus: string,
  branches: string[],
): string | null {
  if (!branches.length) return extracted;
  if (
    extracted &&
    branches.some((name) => name.toLowerCase() === extracted.toLowerCase())
  ) {
    return (
      branches.find((name) => name.toLowerCase() === extracted.toLowerCase()) ??
      extracted
    );
  }
  const mentioned = branches.filter((name) => {
    if (/^(main|master)$/i.test(name)) return false;
    return new RegExp(`\\b${escapeRegExp(name)}\\b`, 'i').test(corpus);
  });
  if (mentioned.length === 1) return mentioned[0] ?? null;
  const slash = mentioned.find((name) => name.includes('/'));
  if (slash) return slash;
  return mentioned[0] ?? null;
}

export function extractGithubBaseBranch(query: string): string {
  const matches = [
    ...query.matchAll(
      /\b(?:into|to|onto)\s+[`"']?(main|master|[a-zA-Z0-9._/-]+)[`"']?/gi,
    ),
  ];
  const preferred = matches
    .map((match) => match[1])
    .find((base) => base && /^(main|master)$/i.test(base));
  if (preferred) return preferred.toLowerCase();

  const skip = new Set([
    ...BRANCH_STOPWORDS,
    'be',
    'a',
    'an',
    'the',
    'github',
  ]);
  for (const match of matches) {
    const base = match[1];
    if (
      base &&
      BRANCH_NAME_RE.test(base) &&
      !skip.has(base.toLowerCase())
    ) {
      return base;
    }
  }
  return 'main';
}

export function extractGithubPullNumber(query: string): number | null {
  const match =
    query.match(/\b(?:pull request|pr)\s*#?\s*(\d+)\b/i) ||
    query.match(/#(\d+)\b/);
  const value = match?.[1] ? Number(match[1]) : NaN;
  return Number.isInteger(value) && value > 0 ? value : null;
}

export function extractGithubPullNumberFromToolText(
  text: string,
): number | null {
  const jsonNumber = text.match(/"number"\s*:\s*(\d+)/);
  if (jsonNumber?.[1]) {
    const value = Number(jsonNumber[1]);
    if (Number.isInteger(value) && value > 0) return value;
  }
  return extractGithubPullNumber(text);
}

export function findGithubOpenPrNumber(
  listText: string,
  head: string,
  base: string,
): number | null {
  if (!listText.trim() || !head || !base) return null;
  const re = new RegExp(
    `- #(\\d+)[^\\n]*\\s${escapeRegExp(head)}→${escapeRegExp(base)}\\b`,
    'i',
  );
  const match = listText.match(re);
  const value = match?.[1] ? Number(match[1]) : NaN;
  return Number.isInteger(value) && value > 0 ? value : null;
}

export function extractGithubCommitMessage(query: string): string {
  const m =
    query.match(
      /\bcommit message\s+(?:like\s+)?["']([^"']+)["']/i,
    ) ||
    query.match(/\bcommit message\s+(?:like\s+)?[“”]([^”]+)[“”]/i);
  return m?.[1]?.trim() || 'chore: update via Contextual';
}

export type GithubFileUpsertSpec = { path: string; content: string };

/**
 * Pull file path + content pairs from create/add-files prompts.
 * Supports lines like: `README.md — short markdown...` or `1) path hello.txt — contents: Hello`.
 */
export function extractGithubFileUpsertSpecs(
  query: string,
): GithubFileUpsertSpec[] {
  const specs: GithubFileUpsertSpec[] = [];
  const lineRe =
    /(?:^|\n)\s*(?:\d+[).:-]\s*)?(?:path\s+)?([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+)\s*[—–:-]+\s*(?:contents?:\s*|JSON:\s*)?([^\n]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = lineRe.exec(query)) !== null) {
    const path = match[1].trim();
    let content = match[2].trim();
    if (!path || !FILE_EXT_RE.test(path)) continue;

    // Prefer inline JSON objects when present on the same line / nearby.
    const jsonInline = content.match(/(\{[\s\S]*\})/);
    if (jsonInline && /\.json$/i.test(path)) {
      content = jsonInline[1];
    } else if (/^short markdown\b/i.test(content) || /^markdown\b/i.test(content)) {
      content = [
        `# ${path.replace(/\.md$/i, '') === 'README' ? 'Smoke test' : path}`,
        '',
        content.replace(/^short markdown\s*(explaining\s*)?/i, '').trim() ||
          'Temporary Contextual connector test repository. Safe to delete.',
      ].join('\n');
      if (content.split('\n').length < 3) {
        content = [
          '# Contextual connector smoke test',
          '',
          'Temporary Contextual connector test repository. Safe to delete.',
        ].join('\n');
      }
    } else if (/^contents?:\s*/i.test(match[0])) {
      content = content.replace(/^contents?:\s*/i, '');
    }

    // Multi-line JSON: if content starts with { but incomplete, try to grab from query.
    if (/\.json$/i.test(path) && content.startsWith('{') && !content.endsWith('}')) {
      const fromPath = query.slice(match.index ?? 0);
      const json = fromPath.match(/(\{[\s\S]*?\})/);
      if (json) content = json[1];
    }

    specs.push({ path, content });
  }

  // Dedupe by path (last wins).
  const byPath = new Map<string, GithubFileUpsertSpec>();
  for (const spec of specs) byPath.set(spec.path, spec);
  return [...byPath.values()];
}

/** Parse `owner/repo` full names from live list/detail context. */
export function parseGithubFullNamesFromContext(text: string): Array<{
  owner: string;
  repo: string;
  fullName: string;
}> {
  const found = new Map<string, { owner: string; repo: string; fullName: string }>();
  const patterns = [
    /\*\*([a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+)\*\*/g,
    /GitHub results \(live\)\s*[—–-]\s*([a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+)/gi,
    /(?:^|\n)\s*-\s+\*\*?([a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+)\*\*?/g,
    /"fullName":\s*"([a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+)"/g,
    /github\.com\/([a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+)/gi,
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      const fullName = match[1];
      if (!fullName || found.has(fullName.toLowerCase())) continue;
      const [owner, repo] = fullName.split('/');
      if (!owner || !repo || looksLikeGithubFilePathSegment(repo)) continue;
      found.set(fullName.toLowerCase(), { owner, repo, fullName });
    }
  }
  return [...found.values()];
}

/**
 * Resolve which repos to deep-inspect from the user query + conversation +
 * any live list already in context (ChatGPT-style: open the named repo, else
 * sample the first few when ranking/analyzing).
 */
export function resolveGithubInspectTargets(
  query: string,
  contextText: string,
  recentText = '',
  maxTargets = 3,
): Array<{ owner: string; repo: string }> {
  if (isGithubDeterministicMutationIntent(query)) return [];

  const corpus = [query, recentText].filter(Boolean).join('\n');
  const listed = parseGithubFullNamesFromContext(
    [contextText, recentText].filter(Boolean).join('\n'),
  );

  const exact = extractGithubOwnerRepo(corpus);
  if (exact) {
    return [{ owner: exact.owner, repo: exact.repo }];
  }

  // Bare repo name mentions (e.g. "Q-Flow") against the live list.
  const mentioned: Array<{ owner: string; repo: string }> = [];
  for (const r of listed) {
    const repoRe = new RegExp(`\\b${escapeRegExp(r.repo)}\\b`, 'i');
    const fullRe = new RegExp(`\\b${escapeRegExp(r.fullName)}\\b`, 'i');
    if (repoRe.test(corpus) || fullRe.test(corpus)) {
      mentioned.push({ owner: r.owner, repo: r.repo });
    }
  }
  if (mentioned.length) {
    return mentioned.slice(0, maxTargets);
  }

  // Named "inspect Foo" with no list match → do not guess other repos.
  const namedFollowUp =
    /\b(inspect|analyze|analyse|dig\s+into|look\s+at|explore)\b\s+[`"']?[a-z0-9][a-z0-9_.-]{1,80}/i.test(
      query,
    );
  if (namedFollowUp && !extractGithubOwnerRepo(query)) {
    return [];
  }

  // Rank / compare / analyze my repos → deep-inspect a small sample.
  if (isGithubRepoInspectIntent(query) && listed.length) {
    return listed.slice(0, maxTargets).map((r) => ({
      owner: r.owner,
      repo: r.repo,
    }));
  }

  return [];
}

/** Whether deep file/repo detail already exists in context for this repo. */
export function hasGithubDeepContext(
  context: string,
  owner: string,
  repo: string,
): boolean {
  const full = `${owner}/${repo}`;
  const escaped = escapeRegExp(full);
  return (
    new RegExp(
      `GitHub results \\(live\\).*${escaped}.*(details|root files|file )`,
      'i',
    ).test(context) ||
    new RegExp(
      `GitHub results \\(live\\)\\s*[—–-]\\s*${escaped}\\s+(details|root files)`,
      'i',
    ).test(context) ||
    (new RegExp(`"fullName":\\s*"${escaped}"`, 'i').test(context) &&
      /(?:type: (?:file|dir)|package\.json|README)/i.test(context))
  );
}

export const GITHUB_KEY_FILE_CANDIDATES = [
  'package.json',
  'README.md',
  'README',
  'readme.md',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'composer.json',
  'Gemfile',
  'tsconfig.json',
  'next.config.ts',
  'next.config.js',
  'Dockerfile',
  'docker-compose.yml',
  'pnpm-workspace.yaml',
  'turbo.json',
  'nx.json',
] as const;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
