'use client';

import {
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import hljs from 'highlight.js/lib/common';
import {
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  RefreshCwIcon,
  XIcon,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import { isPreviewableLanguage } from './parseMessageContent';
import { CodeSandbox } from './CodeSandbox';

export type CodeFile = {
  language: string;
  code: string;
  /** Pre-highlighted React tree from react-markdown when available. */
  highlighted?: ReactNode;
};

const LANGUAGE_LABELS: Record<string, string> = {
  js: 'Javascript',
  javascript: 'Javascript',
  jsx: 'Javascript',
  ts: 'Typescript',
  typescript: 'Typescript',
  tsx: 'Typescript',
  py: 'Python',
  python: 'Python',
  css: 'CSS',
  html: 'HTML',
  json: 'JSON',
  md: 'Markdown',
  markdown: 'Markdown',
  sh: 'Shell',
  bash: 'Shell',
  shell: 'Shell',
  sql: 'SQL',
  yml: 'YAML',
  yaml: 'YAML',
  svg: 'SVG',
  mermaid: 'Mermaid',
};

const FILE_EXTENSIONS: Record<string, string> = {
  javascript: 'js',
  js: 'js',
  jsx: 'jsx',
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  python: 'py',
  py: 'py',
  markdown: 'md',
  md: 'md',
  shell: 'sh',
  bash: 'sh',
  sh: 'sh',
  yaml: 'yml',
  yml: 'yml',
  html: 'html',
  css: 'css',
  svg: 'svg',
};

const COLLAPSED_LINE_COUNT = 4;

export function languageLabel(language: string) {
  const key = language.toLowerCase();
  if (!key) return 'Text';
  return LANGUAGE_LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
}

function fileExtension(language: string) {
  const key = language.toLowerCase();
  return FILE_EXTENSIONS[key] ?? (key || 'txt');
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function highlightPlainCode(language: string, code: string): string {
  const key = language.toLowerCase();
  try {
    if (key && hljs.getLanguage(key)) {
      return hljs.highlight(code, { language: key }).value;
    }
    return hljs.highlightAuto(code).value;
  } catch {
    return escapeHtml(code);
  }
}

export function codeScreenCanPreview(files: CodeFile[]): boolean {
  return files.some((file) => {
    const lang = file.language.toLowerCase();
    return isPreviewableLanguage(lang) || lang === 'css' || lang === 'html';
  });
}

export type CodePreview = {
  /** Language for the chat canvas panel. */
  language: string;
  /** Source passed to the canvas panel (raw svg/mermaid/html). */
  content: string;
  /** Fully formed HTML document for the local preview iframe. */
  srcDoc: string;
  title: string;
};

/** Build a single preview document from one or more related files. */
export function buildCodePreview(files: CodeFile[]): CodePreview | null {
  if (!codeScreenCanPreview(files)) return null;

  const byLang = new Map(
    files.map((file) => [file.language.toLowerCase(), file.code] as const),
  );
  const html = byLang.get('html');
  const css = byLang.get('css');
  const js =
    byLang.get('javascript') ??
    byLang.get('js') ??
    byLang.get('jsx') ??
    byLang.get('tsx');
  const svg = byLang.get('svg');
  const mermaid = byLang.get('mermaid');

  if (html || css) {
    const style = css ? `<style>\n${css}\n</style>` : '';
    const script = js ? `<script>\n${js}\n</script>` : '';
    const body =
      html ?? '<div class="demo"><h1>Style preview</h1><p>Sample content</p></div>';
    let srcDoc: string;
    if (/<html[\s>]/i.test(body) || /<!doctype/i.test(body)) {
      srcDoc = body;
      if (style) {
        srcDoc = /<\/head>/i.test(srcDoc)
          ? srcDoc.replace(/<\/head>/i, `${style}</head>`)
          : srcDoc.replace(/<body/i, `${style}<body`);
      }
      if (script) {
        srcDoc = /<\/body>/i.test(srcDoc)
          ? srcDoc.replace(/<\/body>/i, `${script}</body>`)
          : `${srcDoc}${script}`;
      }
    } else {
      srcDoc = `<!doctype html><html><head><meta charset="utf-8"/>${style}</head><body>${body}${script}</body></html>`;
    }
    return {
      language: 'html',
      content: srcDoc,
      srcDoc,
      title: html ? 'HTML preview' : 'CSS preview',
    };
  }

  if (svg) {
    const markup = svg.trim().startsWith('<svg')
      ? svg
      : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">${svg}</svg>`;
    return {
      language: 'svg',
      content: svg,
      srcDoc: `<!doctype html><html><head><meta charset="utf-8"/><style>html,body{margin:0;min-height:100%;background:#f8fafc;display:flex;justify-content:center;align-items:flex-start;padding:16px}svg{max-width:100%;height:auto}</style></head><body>${markup}</body></html>`,
      title: 'SVG preview',
    };
  }
  if (mermaid) {
    const diagram = JSON.stringify(mermaid);
    return {
      language: 'mermaid',
      content: mermaid,
      srcDoc: `<!doctype html><html><head><meta charset="utf-8"/><style>html,body{margin:0;min-height:100%;background:#fff;color:#0f172a;font-family:ui-sans-serif,system-ui}body{padding:16px}.error{color:#b91c1c;white-space:pre-wrap;font-size:12px}</style><script type="module">
import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
mermaid.initialize({ startOnLoad: false, theme: 'neutral', securityLevel: 'strict' });
try {
  const { svg } = await mermaid.render('preview-diagram', ${diagram});
  document.getElementById('root').innerHTML = svg;
} catch (error) {
  const message = error && typeof error === 'object' && 'str' in error ? String(error.str) : String(error);
  document.getElementById('root').innerHTML = '<pre class="error">Mermaid could not render this diagram.\\n\\n' + message.replaceAll('<','&lt;') + '</pre>';
}
</script></head><body><div id="root">Rendering…</div></body></html>`,
      title: 'Mermaid preview',
    };
  }

  const previewable = files.find((file) =>
    isPreviewableLanguage(file.language),
  );
  if (previewable) {
    const content = previewable.code;
    const language = previewable.language.toLowerCase();
    return {
      language,
      content,
      srcDoc:
        language === 'html' || content.includes('<')
          ? /<html[\s>]/i.test(content) || /<!doctype/i.test(content)
            ? content
            : `<!doctype html><html><head><meta charset="utf-8"/></head><body>${content}</body></html>`
          : `<!doctype html><html><head><meta charset="utf-8"/></head><body><pre>${escapeHtml(content)}</pre></body></html>`,
      title: `${languageLabel(previewable.language)} preview`,
    };
  }

  return null;
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      aria-label={copied ? 'Copied' : 'Copy code'}
      className="inline-flex size-7 items-center justify-center rounded-md text-[#a1a1aa] transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
    >
      {copied ? (
        <CheckIcon className="size-3.5 text-white" />
      ) : (
        <CopyIcon className="size-3.5" />
      )}
    </button>
  );
}

function downloadCode(language: string, code: string) {
  const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `snippet.${fileExtension(language)}`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function CodeEditorView({
  language,
  code,
  highlighted,
  tall = false,
  collapsed = false,
}: {
  language: string;
  code: string;
  highlighted?: ReactNode;
  tall?: boolean;
  collapsed?: boolean;
}) {
  const source = code.replace(/\n$/, '');
  const allLines = source.length === 0 ? [''] : source.split('\n');
  const truncated = collapsed && allLines.length > COLLAPSED_LINE_COUNT;
  const visibleLines = truncated
    ? allLines.slice(0, COLLAPSED_LINE_COUNT)
    : allLines;
  const plainVisible = truncated
    ? `${visibleLines.join('\n')}\n…`
    : source;

  const html = useMemo(() => {
    if (highlighted && !truncated) return null;
    return highlightPlainCode(language, plainVisible.replace(/\n…$/, ''));
  }, [highlighted, truncated, language, plainVisible]);

  return (
    <div
      className={cn(
        'chat-code relative overflow-hidden rounded-[10px] bg-[#0c0c0c]',
        tall ? 'max-h-[70vh] overflow-auto' : null,
      )}
    >
      <div className="flex min-w-full px-4 py-3 font-mono text-[13px] leading-5.5">
        <ol className="sticky left-0 m-0 shrink-0 list-none bg-[#0c0c0c] pr-4 text-right text-shell-muted select-none">
          {visibleLines.map((_, index) => (
            <li key={index} className="h-5.5">
              {index + 1}.
            </li>
          ))}
          {truncated ? <li className="h-5.5 text-[#6b6b73]">…</li> : null}
        </ol>
        {highlighted && !truncated ? (
          <pre className="m-0 min-w-0 flex-1 overflow-visible bg-transparent p-0 text-[13px] leading-5.5 text-[#ececec]">
            {highlighted}
          </pre>
        ) : (
          <pre className="m-0 min-w-0 flex-1 overflow-visible bg-transparent p-0 text-[13px] leading-5.5 text-[#ececec]">
            <code
              className={cn(
                'block font-mono text-[13px] leading-5.5 whitespace-pre text-[#ececec]',
                language ? `language-${language}` : undefined,
              )}
              dangerouslySetInnerHTML={{
                __html: truncated && html ? `${html}\n…` : (html ?? escapeHtml(plainVisible)),
              }}
            />
          </pre>
        )}
      </div>
      {truncated ? (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-t from-[#0c0c0c] to-transparent"
        />
      ) : null}
    </div>
  );
}

function Toolbar({
  files,
  activeIndex,
  onSelect,
  onOpenPreview,
  preview,
  active,
}: {
  files: CodeFile[];
  activeIndex: number;
  onSelect: (index: number) => void;
  onOpenPreview?: () => void;
  preview: ReturnType<typeof buildCodePreview>;
  active: CodeFile;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-2 py-1.5">
      <div
        role="tablist"
        aria-label="Code files"
        className="flex min-w-0 items-center gap-1 overflow-x-auto"
      >
        {files.map((file, index) => {
          const tabLabel = languageLabel(file.language);
          const selected = index === activeIndex;
          return (
            <button
              key={`${file.language}-${index}`}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => onSelect(index)}
              className={cn(
                'shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none',
                selected
                  ? 'bg-[#141414] text-white'
                  : 'text-[#a1a1aa] hover:bg-white/5 hover:text-white',
              )}
            >
              {tabLabel}
            </button>
          );
        })}
      </div>
      <div className="flex shrink-0 items-center gap-1 text-[#a1a1aa]">
        {preview ? (
          <button
            type="button"
            onClick={onOpenPreview}
            aria-label="Preview code"
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
          >
            <EyeIcon className="size-3.5" />
            Preview
          </button>
        ) : null}
        <CopyButton value={active.code} />
        <button
          type="button"
          onClick={() => downloadCode(active.language, active.code)}
          aria-label="Download code"
          className="inline-flex size-7 items-center justify-center rounded-md transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
        >
          <DownloadIcon className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

export function CodeScreen({
  files,
  showHeading = true,
}: {
  files: CodeFile[];
  showHeading?: boolean;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewReload, setPreviewReload] = useState(0);
  const safeIndex = Math.min(activeIndex, Math.max(files.length - 1, 0));
  const active = files[safeIndex] ?? files[0];
  const preview = useMemo(() => buildCodePreview(files), [files]);
  const label = languageLabel(active?.language ?? '');

  function openPreview() {
    if (!preview) return;
    setPreviewReload((value) => value + 1);
    setPreviewOpen(true);
  }

  if (!active) return null;

  return (
    <div className="not-prose my-4 block w-full">
      {showHeading ? (
        <p className="mb-2 text-sm font-semibold text-white">{label} code</p>
      ) : null}
      <div className="overflow-hidden rounded-[14px] bg-[#2a2a2a] p-1.5">
        <div className="flex items-center justify-between gap-3 px-2 py-1.5">
          <div
            role="tablist"
            aria-label="Code files"
            className="flex min-w-0 items-center gap-1 overflow-x-auto"
          >
            {files.map((file, index) => {
              const tabLabel = languageLabel(file.language);
              const selected = index === safeIndex;
              return (
                <button
                  key={`${file.language}-${index}`}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveIndex(index)}
                  className={cn(
                    'shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none',
                    selected
                      ? 'bg-[#141414] text-white'
                      : 'text-[#a1a1aa] hover:bg-white/5 hover:text-white',
                  )}
                >
                  {tabLabel}
                </button>
              );
            })}
          </div>
          <div className="flex shrink-0 items-center gap-1 text-[#a1a1aa]">
            {preview ? (
              <button
                type="button"
                onClick={openPreview}
                aria-label="Preview code"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
              >
                <EyeIcon className="size-3.5" />
                Preview
              </button>
            ) : null}
            <CopyButton value={active.code} />
            <button
              type="button"
              onClick={() => downloadCode(active.language, active.code)}
              aria-label="Download code"
              className="inline-flex size-7 items-center justify-center rounded-md transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
            >
              <DownloadIcon className="size-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-1 text-xs transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
            >
              Expand
              <ChevronRightIcon className="size-3.5" />
            </button>
          </div>
        </div>
        <CodeEditorView
          language={active.language}
          code={active.code}
          highlighted={active.highlighted}
          collapsed
        />
      </div>
      {/* DOM snippets use Preview; keep Run only for plain JS/Python sandboxes. */}
      {!preview ? (
        <CodeSandbox language={active.language} code={active.code} />
      ) : null}
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-hidden border-white/10 bg-[#161616] p-4 sm:p-5">
          <DialogTitle className="pr-8 text-sm font-semibold text-white">
            {label} code
          </DialogTitle>
          <DialogDescription className="sr-only">
            Expanded {label} code block
          </DialogDescription>
          <div className="overflow-hidden rounded-[14px] bg-[#2a2a2a] p-1.5">
            <Toolbar
              files={files}
              activeIndex={safeIndex}
              onSelect={setActiveIndex}
              onOpenPreview={openPreview}
              preview={preview}
              active={active}
            />
            <CodeEditorView
              language={active.language}
              code={active.code}
              highlighted={active.highlighted}
              tall
            />
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="flex h-[min(85vh,52rem)] max-w-5xl flex-col gap-0 overflow-hidden border-white/10 bg-[#161616] p-0 sm:p-0 [&>button]:hidden">
          <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
            <div className="min-w-0">
              <DialogTitle className="truncate text-sm font-semibold text-white">
                {preview?.title ?? 'Preview'}
              </DialogTitle>
              <DialogDescription className="sr-only">
                Live preview of the code snippet
              </DialogDescription>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => setPreviewReload((value) => value + 1)}
                aria-label="Refresh preview"
                className="inline-flex size-8 items-center justify-center rounded-md text-[#a1a1aa] transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
              >
                <RefreshCwIcon className="size-4" />
              </button>
              <DialogClose
                aria-label="Close preview"
                className="inline-flex size-8 items-center justify-center rounded-md text-[#a1a1aa] transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-white/30 focus-visible:outline-none"
              >
                <XIcon className="size-4" />
              </DialogClose>
            </div>
          </div>
          {preview ? (
            <iframe
              key={previewReload}
              title={preview.title}
              sandbox="allow-scripts"
              srcDoc={preview.srcDoc}
              className="min-h-0 w-full flex-1 border-0 bg-white"
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}
