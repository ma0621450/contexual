'use client';

import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useContext,
  useMemo,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import type { PluggableList } from 'unified';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkBreaks from 'remark-breaks';
import rehypeKatex from 'rehype-katex';
import rehypeHighlight from 'rehype-highlight';
import { CheckIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DiffBlock, MermaidBlock, DownloadBlock, CitationChip } from './RichBlocks';
import { CodeScreen } from './CodeScreen';
import {
  splitEmbeddedLanguageBlocks,
  splitMarkdownCodeProjects,
} from './code-projects';
import { splitDownloadLinks } from './download-utils';
import 'katex/dist/katex.min.css';

const InsideCodeBlock = createContext(false);
const CanvasActionContext = createContext<
  ((language: string, code: string, title?: string) => void) | undefined
>(undefined);

function trimTrailingNewline(node: ReactNode): ReactNode {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node).replace(/\n$/, '');
  }
  if (Array.isArray(node)) {
    if (node.length === 0) return node;
    const next = node.slice();
    next[next.length - 1] = trimTrailingNewline(next[next.length - 1]);
    return next;
  }
  if (isValidElement(node)) {
    const props = node.props as { children?: ReactNode };
    return cloneElement(
      node,
      props,
      trimTrailingNewline(props.children),
    );
  }
  return node;
}

function toPlainText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') {
    return '';
  }
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(toPlainText).join('');
  }
  if (isValidElement(node)) {
    return toPlainText((node.props as { children?: ReactNode }).children);
  }
  return '';
}

function readLanguage(node: ReactNode): string {
  for (const child of Children.toArray(node)) {
    if (!isValidElement(child)) continue;
    const className = (child.props as { className?: string }).className ?? '';
    const match = /language-([\w#+.-]+)/.exec(className);
    if (match?.[1]) return match[1];
  }
  return '';
}

function CodeBlock({ children }: { children: ReactNode }) {
  const language = readLanguage(children);
  const code = toPlainText(children);
  const onOpenCanvas = useContext(CanvasActionContext);
  const normalized = language.toLowerCase();

  if (normalized === 'diff') {
    return <DiffBlock content={code} />;
  }

  if (normalized === 'mermaid') {
    return (
      <MermaidBlock
        content={code}
        onOpenCanvas={
          onOpenCanvas
            ? () => onOpenCanvas('mermaid', code, 'Mermaid preview')
            : undefined
        }
      />
    );
  }

  const files = splitEmbeddedLanguageBlocks(language, code);
  // Multi-file bodies lose per-file react-markdown highlighting; CodeScreen
  // re-highlights with highlight.js.
  if (files.length > 1) {
    return <CodeScreen files={files} />;
  }

  return (
    <CodeScreen
      files={[
        {
          language,
          code,
          highlighted: (
            <code
              className={cn(
                'block font-mono text-[13px] leading-5.5 whitespace-pre text-[#ececec]',
                language ? `language-${language}` : undefined,
              )}
            >
              {trimTrailingNewline(children)}
            </code>
          ),
        },
      ]}
    />
  );
}

function Code({
  className,
  children,
  ...props
}: ComponentPropsWithoutRef<'code'>) {
  const insideCodeBlock = useContext(InsideCodeBlock);
  const isBlock =
    insideCodeBlock ||
    /\blanguage-/.test(className ?? '') ||
    /\bhljs\b/.test(className ?? '');

  if (isBlock) {
    return (
      <code
        className={cn(
          'block font-mono text-[13px] leading-5.5 whitespace-pre text-[#ececec]',
          className,
        )}
        {...props}
      >
        {trimTrailingNewline(children)}
      </code>
    );
  }

  const text = toPlainText(children);
  const citationMatch = /^【(.+)】$/.exec(text.trim());
  if (citationMatch) {
    return <CitationChip label={citationMatch[1]} />;
  }

  return (
    <code
      className="rounded-md bg-muted px-[0.35em] py-[0.1em] font-mono text-[0.85em] text-foreground"
      {...props}
    >
      {children}
    </code>
  );
}

const components: Components = {
  pre: ({ children }) => (
    <InsideCodeBlock.Provider value={true}>
      <CodeBlock>{children}</CodeBlock>
    </InsideCodeBlock.Provider>
  ),
  code: Code,
  h1: ({ children }) => (
    <h1 className="mt-6 mb-3 scroll-m-20 text-xl font-semibold tracking-tight first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-6 mb-3 scroll-m-20 text-lg font-semibold tracking-tight first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-5 mb-2 scroll-m-20 text-base font-semibold tracking-tight first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mt-4 mb-2 text-sm font-semibold tracking-tight first:mt-0">
      {children}
    </h4>
  ),
  h5: ({ children }) => (
    <h5 className="mt-4 mb-2 text-sm font-semibold first:mt-0">{children}</h5>
  ),
  h6: ({ children }) => (
    <h6 className="mt-4 mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase first:mt-0">
      {children}
    </h6>
  ),
  p: ({ children }) => (
    <p className="my-3 leading-7 first:mt-0 last:mb-0 [&_code]:align-baseline">
      {children}
    </p>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => (
    <del className="text-muted-foreground line-through">{children}</del>
  ),
  ul: ({ children, className }) => (
    <ul
      className={cn(
        'my-3 ml-1 list-outside list-disc space-y-1.5 pl-5 marker:text-muted-foreground first:mt-0 last:mb-0',
        className?.includes('contains-task-list') && 'list-none pl-1',
      )}
    >
      {children}
    </ul>
  ),
  ol: ({ children, start }) => (
    <ol
      start={start}
      className="my-3 ml-1 list-outside list-decimal space-y-1.5 pl-5 marker:font-medium marker:text-muted-foreground first:mt-0 last:mb-0"
    >
      {children}
    </ol>
  ),
  li: ({ children, className }) => (
    <li
      className={cn(
        'leading-7 [&>ol]:my-1.5 [&>ul]:my-1.5',
        className?.includes('task-list-item') && 'flex items-start gap-2',
      )}
    >
      {children}
    </li>
  ),
  input: ({ checked, type }) =>
    type === 'checkbox' ? (
      <span
        aria-hidden
        className={cn(
          'mt-1.5 flex size-4 shrink-0 items-center justify-center rounded border',
          checked
            ? 'border-primary bg-primary text-primary-foreground'
            : 'border-border bg-background',
        )}
      >
        {checked ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
      </span>
    ) : null,
  blockquote: ({ children }) => (
    <blockquote className="my-4 border-l-2 border-primary/40 bg-muted/40 py-1 pl-4 text-muted-foreground italic first:mt-0 last:mb-0">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-6 border-border" />,
  a: ({ children, href, download }) => (
    <a
      href={href}
      download={download}
      target={href?.startsWith('data:') ? undefined : '_blank'}
      rel={href?.startsWith('data:') ? undefined : 'noreferrer noopener'}
      className="font-medium text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:decoration-primary"
    >
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="my-4 w-full overflow-x-auto rounded-xl border border-border shadow-sm first:mt-0 last:mb-0">
      <table className="w-full min-w-[20rem] border-collapse text-sm">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-muted/70 text-foreground">{children}</thead>
  ),
  tbody: ({ children }) => (
    <tbody className="divide-y divide-border bg-card/40">{children}</tbody>
  ),
  tr: ({ children }) => (
    <tr className="border-b border-border transition-colors even:bg-muted/20 hover:bg-muted/35">
      {children}
    </tr>
  ),
  th: ({ children, style }) => (
    <th
      style={style}
      className="px-3.5 py-2.5 text-left text-xs font-semibold tracking-wide whitespace-nowrap text-foreground uppercase"
    >
      {children}
    </th>
  ),
  td: ({ children, style }) => (
    <td style={style} className="px-3.5 py-2.5 align-top leading-6">
      {children}
    </td>
  ),
  img: ({ src, alt }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={typeof src === 'string' ? src : undefined}
      alt={alt ?? ''}
      loading="lazy"
      className="my-4 max-w-full rounded-xl border border-border"
    />
  ),
};

const remarkPlugins: PluggableList = [remarkGfm, remarkMath, remarkBreaks];
const rehypePlugins: PluggableList = [
  rehypeKatex,
  [rehypeHighlight, { detect: true, ignoreMissing: true }],
];

function MarkdownBody({
  content,
  className,
  onOpenCanvas,
}: {
  content: string;
  className?: string;
  onOpenCanvas?: (language: string, code: string, title?: string) => void;
}) {
  const segments = useMemo(
    () => splitMarkdownCodeProjects(content),
    [content],
  );

  return (
    <CanvasActionContext.Provider value={onOpenCanvas}>
      <div
        className={cn(
          'markdown-body text-[0.9375rem] wrap-break-word text-foreground',
          className,
        )}
      >
        {segments.map((segment, index) => {
          if (segment.type === 'code-project') {
            return (
              <CodeScreen key={`project-${index}`} files={segment.files} />
            );
          }

          return (
            <ReactMarkdown
              key={`md-${index}`}
              components={components}
              remarkPlugins={remarkPlugins}
              rehypePlugins={rehypePlugins}
            >
              {segment.content}
            </ReactMarkdown>
          );
        })}
      </div>
    </CanvasActionContext.Provider>
  );
}

export const Markdown = memo(function Markdown({
  content,
  className,
  onOpenCanvas,
}: {
  content: string;
  className?: string;
  onOpenCanvas?: (language: string, code: string, title?: string) => void;
}) {
  const segments = useMemo(() => splitDownloadLinks(content), [content]);
  const hasDownloads = segments.some((segment) => segment.type === 'download');

  if (!hasDownloads) {
    return (
      <MarkdownBody
        content={content}
        className={className}
        onOpenCanvas={onOpenCanvas}
      />
    );
  }

  return (
    <div className={cn('space-y-3', className)}>
      {segments.map((segment, index) =>
        segment.type === 'download' ? (
          <DownloadBlock
            key={`download-${index}`}
            filename={segment.filename}
            content={segment.content}
            mimeType={segment.mimeType}
            label={segment.label}
          />
        ) : (
          <MarkdownBody
            key={`md-${index}`}
            content={segment.content}
            onOpenCanvas={onOpenCanvas}
          />
        ),
      )}
    </div>
  );
});
