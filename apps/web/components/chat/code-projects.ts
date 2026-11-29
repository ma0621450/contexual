export type MarkdownCodeSegment =
  | { type: 'markdown'; content: string }
  | {
      type: 'code-project';
      files: { language: string; code: string }[];
    };

export type CodeProjectFile = {
  language: string;
  code: string;
};

const SPECIAL_LANGS = new Set([
  'diff',
  'mermaid',
  'mcq',
  'canvas',
  'artifact',
  'collapse',
  'filetree',
  'tool',
  'step',
  'tool-step',
  'csv',
  'tsv',
  'download',
]);

type Fence = {
  startLine: number;
  endLine: number;
  language: string;
  code: string;
  special: boolean;
};

/** ` ``` ` / ` ```` ` with only trailing whitespace. */
function isClosingFence(line: string) {
  return /^`{3,}\s*$/.test(line);
}

/**
 * Opening fence with a language tag, including glued forms like ` ```css `
 * or ` ``````css ` (3+ backticks + language).
 */
function matchLanguageFence(line: string): string | null {
  const match = /^`{3,}([a-zA-Z][\w#+.-]*)\s*$/.exec(line.trim());
  return match?.[1]?.toLowerCase() ?? null;
}

function parseFenceLanguage(meta: string) {
  const token = meta.trim().split(/\s+/)[0] ?? '';
  return token.toLowerCase();
}

/**
 * Models often glue languages without closing fences:
 * ```javascript
 * ...
 * ```css
 * ...
 * ```html
 * ...
 * ```
 * Insert missing closers so each language becomes its own fence.
 */
export function repairGluedCodeFences(content: string): string {
  if (!content.includes('```')) return content;

  const lines = content.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;

  for (const line of lines) {
    const languageFence = matchLanguageFence(line);

    if (!inFence) {
      out.push(line);
      if (line.trimStart().startsWith('```')) {
        inFence = !isClosingFence(line.trim());
      }
      continue;
    }

    if (isClosingFence(line.trim())) {
      out.push('```');
      inFence = false;
      continue;
    }

    if (languageFence) {
      out.push('```');
      out.push('```' + languageFence);
      continue;
    }

    out.push(line);
  }

  if (inFence) out.push('```');
  return out.join('\n');
}

/**
 * When markdown left a single fence whose body still contains ` ```css `
 * markers, split that body into tab files for CodeScreen.
 */
export function splitEmbeddedLanguageBlocks(
  language: string,
  code: string,
): CodeProjectFile[] {
  const lines = code.split(/\r?\n/);
  const hasEmbedded = lines.some((line) => matchLanguageFence(line));
  if (!hasEmbedded) {
    return [{ language: language || 'text', code }];
  }

  const files: CodeProjectFile[] = [];
  let currentLang = (language || 'text').toLowerCase();
  let current: string[] = [];

  const pushCurrent = () => {
    const body = current.join('\n').replace(/\n+$/, '');
    if (body.trim().length > 0 || files.length === 0) {
      files.push({ language: currentLang || 'text', code: body });
    }
    current = [];
  };

  for (const line of lines) {
    const nextLang = matchLanguageFence(line);
    if (nextLang) {
      pushCurrent();
      currentLang = nextLang;
      continue;
    }
    if (isClosingFence(line.trim()) && current.length === 0) {
      continue;
    }
    if (isClosingFence(line.trim())) {
      // stray closer inside body — ignore
      continue;
    }
    current.push(line);
  }
  pushCurrent();

  return files.length > 0
    ? files
    : [{ language: language || 'text', code }];
}

function findFences(lines: string[]): Fence[] {
  const fences: Fence[] = [];
  let index = 0;

  while (index < lines.length) {
    const raw = lines[index];
    const line = raw.trimEnd();
    const languageFence = matchLanguageFence(line);

    if (!line.trimStart().startsWith('```') || isClosingFence(line.trim())) {
      index += 1;
      continue;
    }

    const language =
      languageFence ?? parseFenceLanguage(line.trim().slice(3));
    const startLine = index;
    index += 1;
    const body: string[] = [];

    while (index < lines.length) {
      const bodyLine = lines[index];
      const trimmed = bodyLine.trim();
      if (isClosingFence(trimmed)) break;
      if (matchLanguageFence(trimmed)) break;
      body.push(bodyLine);
      index += 1;
    }

    const endLine = index < lines.length ? index : lines.length - 1;
    if (index < lines.length && isClosingFence(lines[index].trim())) {
      index += 1;
    }

    fences.push({
      startLine,
      endLine,
      language,
      code: body.join('\n').replace(/\n+$/, ''),
      special: SPECIAL_LANGS.has(language),
    });
  }

  return fences;
}

function sliceLines(lines: string[], start: number, end: number) {
  return lines.slice(start, end).join('\n');
}

/**
 * Groups consecutive ordinary fenced code blocks (only whitespace between)
 * into multi-file code projects so the chat UI can show Javascript / CSS / HTML tabs.
 * Special fences (mermaid, mcq, canvas, …) stay in markdown.
 */
export function splitMarkdownCodeProjects(content: string): MarkdownCodeSegment[] {
  if (!content.includes('```')) {
    return [{ type: 'markdown', content }];
  }

  const repaired = repairGluedCodeFences(content);
  const lines = repaired.split('\n');
  const fences = findFences(lines);
  if (fences.length === 0) {
    return [{ type: 'markdown', content: repaired }];
  }

  const segments: MarkdownCodeSegment[] = [];
  let cursorLine = 0;
  let index = 0;

  while (index < fences.length) {
    const fence = fences[index];
    if (fence.special) {
      index += 1;
      continue;
    }

    const run = [fence];
    let look = index + 1;
    while (look < fences.length) {
      const next = fences[look];
      if (next.special) break;
      const between = lines.slice(
        run[run.length - 1].endLine + 1,
        next.startLine,
      );
      if (between.some((line) => line.trim().length > 0)) break;
      run.push(next);
      look += 1;
    }

    // One fence that still has glued languages in its body.
    const filesFromRun =
      run.length === 1
        ? splitEmbeddedLanguageBlocks(run[0].language, run[0].code)
        : run.map((item) => ({
            language: item.language || 'text',
            code: item.code,
          }));

    if (filesFromRun.length >= 2) {
      if (fence.startLine > cursorLine) {
        const markdown = sliceLines(lines, cursorLine, fence.startLine);
        if (markdown.trim().length > 0 || cursorLine === 0) {
          segments.push({ type: 'markdown', content: markdown });
        }
      }
      segments.push({
        type: 'code-project',
        files: filesFromRun,
      });
      cursorLine = run[run.length - 1].endLine + 1;
      index = look;
      continue;
    }

    index += 1;
  }

  if (cursorLine === 0) {
    return [{ type: 'markdown', content: repaired }];
  }

  if (cursorLine < lines.length) {
    const trailing = sliceLines(lines, cursorLine, lines.length);
    if (trailing.length > 0) {
      segments.push({ type: 'markdown', content: trailing });
    }
  }

  return segments.filter(
    (segment) =>
      segment.type === 'code-project' || segment.content.length > 0,
  );
}
