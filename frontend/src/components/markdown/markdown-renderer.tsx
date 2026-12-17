import { memo, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components, type Options } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import { FileX, ImageOff } from 'lucide-react'

import { CodeBlock as BeuiCodeBlock } from '@/components/beui/code-block'
import { cn } from '@/lib/utils'
import { localPath } from '@/lib/local-path'
import { HtmlArtifact, MermaidArtifact } from './artifact-block'
import { LocalFilesContext } from './local-files'

/*
 * Markdown for agent replies, ported from Phoson-Desktop's markdown-renderer.tsx:
 * GFM (tables, task lists, strikethrough), math with KaTeX, syntax highlighting
 * with Shiki, and ```html / ```mermaid fences as artifacts.
 *
 * Two deliberate differences from Desktop, because this app runs in a browser
 * with a signed-in session and replies may carry injected content:
 * - Raw HTML from the model is sanitized with GitHub's schema (no `style`, no
 *   arbitrary classes) BEFORE KaTeX runs, so only KaTeX's own output is styled.
 *   Desktop allows `style` everywhere, which here would let a reply draw
 *   overlays that imitate the app.
 * - Remote images do not load until clicked: an image URL can leak data to its
 *   server the moment it is fetched.
 */

const SANITIZE_SCHEMA = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    // Keep remark-math's markers so rehype-katex can tell inline from display math.
    code: [['className', /^language-./, 'math-inline', 'math-display']],
  },
}

type Plugins = { remark: Options['remarkPlugins']; rehype: Options['rehypePlugins'] }

// Plugin lists are module-level so they are never recreated. Order matters:
// sanitize the model's HTML, then render math (KaTeX's own output is trusted).
const BASE_PLUGINS: Plugins = { remark: [remarkGfm], rehype: [rehypeRaw, [rehypeSanitize, SANITIZE_SCHEMA]] }
let mathPlugins: Plugins | null = null
let mathLoading: Promise<Plugins> | null = null

function loadMath() {
  mathLoading ??= import('./math').then(({ remarkMath, rehypeKatex }) => {
    mathPlugins = {
      remark: [remarkGfm, remarkMath],
      rehype: [...(BASE_PLUGINS.rehype ?? []), [rehypeKatex, { throwOnError: false, strict: 'ignore' }]],
    }
    return mathPlugins
  })
  return mathLoading
}

/** The plugins for `content`: math support loads the first time a reply contains `$`. */
function usePlugins(content: string): Plugins {
  const wantsMath = content.includes('$')
  const [, setLoaded] = useState(mathPlugins !== null)
  useEffect(() => {
    if (wantsMath && !mathPlugins) void loadMath().then(() => setLoaded(true))
  }, [wantsMath])
  return wantsMath && mathPlugins ? mathPlugins : BASE_PLUGINS
}

/** Guesses a language from the first line when the fence has none. */
function detectLanguage(code: string): string | undefined {
  const firstLine = code.split('\n')[0]?.trim() ?? ''
  const patterns: [RegExp, string][] = [
    [/^(import|export|const|let|var|function|class|interface|type|async|await)\b/, 'typescript'],
    [/^(def|from \S+ import|import \S+$|if __name__|print\()/, 'python'],
    [/^(fn|impl|struct|enum|use|mod|pub)\b/, 'rust'],
    [/^(package|func)\b/, 'go'],
    [/^(#include|int main)/, 'c'],
    [/^(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|WITH)\b/i, 'sql'],
    [/^FROM \S+/, 'dockerfile'],
    [/^(\$ |npm |npx |pnpm |yarn |git |cd |ls |curl |docker |sudo )/, 'bash'],
    [/^<(!DOCTYPE|html|head|body|div|span|p|a|script|style)\b/i, 'html'],
    [/^[.#]?[a-z-]+\s*\{/i, 'css'],
    [/^[{[]\s*("|$)/, 'json'],
    [/^---$|^[\w-]+:\s/, 'yaml'],
  ]
  return patterns.find(([regex]) => regex.test(firstLine))?.[1]
}

function CodeBlock({ code, language, streaming = false }: { code: string; language?: string; streaming?: boolean }) {
  return (
    <BeuiCodeBlock
      className="my-3"
      code={code}
      language={language || detectLanguage(code) || 'text'}
      status={streaming ? 'streaming' : 'complete'}
      maxHeight={480}
    />
  )
}

/** Remote images wait for a click; inline data images (already in the reply) show at once. */
function SafeImage({ src, alt }: { src?: string; alt?: string }) {
  const [load, setLoad] = useState(false)
  if (!src) return null
  let host = ''
  try {
    host = new URL(src, window.location.href).host
  } catch {
    return null
  }
  const remote = !src.startsWith('data:') && host !== window.location.host
  if (remote && !load) {
    return (
      <button
        type="button"
        onClick={() => setLoad(true)}
        className="my-2 inline-flex max-w-full items-center gap-2 rounded-lg border border-[var(--dashboard-border)] px-3 py-2 text-left text-xs text-muted-foreground transition-colors dashboard-hover hover:text-foreground"
        title={src}
      >
        <ImageOff className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">
          {alt ? `${alt} · ` : ''}Load image from {host}
        </span>
      </button>
    )
  }
  return <img src={src} alt={alt ?? ''} referrerPolicy="no-referrer" loading="lazy" className="my-2 max-w-full rounded-xl border border-border/50 dark:border-white/[0.06]" />
}

/** A sandbox path nothing can show, e.g. a file the agent never shared. */
function MissingFile({ label, path }: { label: string; path: string }) {
  return (
    <span title={`${path} was not shared to the chat`} className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-dashed border-[var(--dashboard-border)] px-2 py-0.5 align-middle text-xs text-muted-foreground">
      <FileX className="size-3 shrink-0" />
      <span className="min-w-0 truncate">{label}</span>
    </span>
  )
}

function MarkdownImage({ src, alt }: { src?: string; alt?: string }) {
  const files = useContext(LocalFilesContext)
  const path = localPath(src)
  if (path) return files ? files.image(path, alt) : <MissingFile label={alt || path} path={path} />
  return <SafeImage src={src} alt={alt} />
}

function MarkdownLink({ href, children, ...props }: { href?: string; children?: ReactNode } & Record<string, unknown>) {
  const files = useContext(LocalFilesContext)
  const path = localPath(href)
  // Web addresses, anchors and app routes (other absolute paths) are not sandbox files.
  if (path) return files ? files.link(path, children) : <MissingFile label={path} path={path} />
  return <a className="text-violet underline-offset-3 hover:text-violet-soft hover:underline" target="_blank" rel="noopener noreferrer" href={href} {...props}>{children}</a>
}

function MarkdownRendererBase({ content, className, streaming = false }: { content: string; className?: string; streaming?: boolean }) {
  const plugins = usePlugins(content)
  const components = useMemo<Components>(
    () => ({
      h1: ({ node: _node, ...props }) => <h1 className="mt-5 mb-3 text-xl font-semibold tracking-tight text-foreground" {...props} />,
      h2: ({ node: _node, ...props }) => <h2 className="mt-4 mb-2.5 text-lg font-semibold tracking-tight text-foreground" {...props} />,
      h3: ({ node: _node, ...props }) => <h3 className="mt-3 mb-2 text-base font-semibold tracking-tight text-foreground" {...props} />,
      p: ({ node: _node, ...props }) => <p className="mb-3 leading-relaxed last:mb-0" {...props} />,
      ul: ({ node: _node, ...props }) => <ul className="mb-3 list-disc space-y-1 pl-5" {...props} />,
      ol: ({ node: _node, ...props }) => <ol className="mb-3 list-decimal space-y-1 pl-5" {...props} />,
      li: ({ node: _node, ...props }) => <li className="leading-relaxed" {...props} />,
      blockquote: ({ node: _node, ...props }) => <blockquote className="my-3 border-l-2 border-violet/30 bg-violet/[0.04] py-2 pr-3 pl-4 text-muted-foreground italic" {...props} />,
      code: ({ node: _node, children, className: codeClass, ...props }) => {
        const language = /language-(\w+)/.exec(codeClass ?? '')?.[1] ?? ''
        const code = String(children).replace(/\n$/, '')
        if (language === 'mermaid') return <MermaidArtifact code={code} streaming={streaming} />
        if (language === 'html') return <HtmlArtifact code={code} streaming={streaming} />
        // Fenced blocks have a language class or span lines; the rest is inline code.
        if (codeClass != null || code.includes('\n')) return <CodeBlock code={code} language={language || undefined} streaming={streaming} />
        return (
          <code className="rounded border border-border/50 bg-muted/60 px-1.5 py-0.5 font-mono text-[13px] text-foreground dark:border-white/[0.06] dark:bg-white/[0.04]" {...props}>
            {children}
          </code>
        )
      },
      pre: ({ children }) => <>{children}</>,
      table: ({ node: _node, ...props }) => (
        <div className="my-3 overflow-x-auto rounded-xl border border-border/50 dark:border-white/[0.06]">
          <table className="w-full text-sm" {...props} />
        </div>
      ),
      thead: ({ node: _node, ...props }) => <thead className="bg-muted/60 dark:bg-white/[0.04]" {...props} />,
      th: ({ node: _node, ...props }) => <th className="border-b border-border/50 px-3 py-2 text-left font-semibold text-foreground dark:border-white/[0.06]" {...props} />,
      td: ({ node: _node, ...props }) => <td className="border-b border-border/30 px-3 py-2 text-muted-foreground dark:border-white/[0.04]" {...props} />,
      tr: ({ node: _node, ...props }) => <tr className="transition-colors hover:bg-muted/30 dark:hover:bg-white/[0.02]" {...props} />,
      a: ({ node: _node, href, children, ...props }) => <MarkdownLink href={href} {...props}>{children}</MarkdownLink>,
      img: ({ src, alt }) => <MarkdownImage src={typeof src === 'string' ? src : undefined} alt={alt} />,
      hr: ({ node: _node, ...props }) => <hr className="my-4 border-border/40 dark:border-white/[0.06]" {...props} />,
      strong: ({ node: _node, ...props }) => <strong className="font-semibold text-foreground" {...props} />,
      del: ({ node: _node, ...props }) => <del className="text-muted-foreground line-through" {...props} />,
      input: ({ node: _node, type, checked, ...props }) =>
        type === 'checkbox' ? <input type="checkbox" checked={checked} readOnly className="mr-2 size-4 accent-violet" {...props} /> : <input type={type} {...props} />,
    }),
    [streaming],
  )

  return (
    <div className={cn('prose-chat', className)}>
      <ReactMarkdown remarkPlugins={plugins.remark} rehypePlugins={plugins.rehype} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  )
}

/** Memoized by content and streaming: only the block that changes re-runs remark, rehype and KaTeX. */
export const MarkdownRenderer = memo(MarkdownRendererBase)
