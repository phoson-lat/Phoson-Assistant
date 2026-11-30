import { useEffect, useId, useRef, useState, type ComponentType, type ReactNode } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Code, Code2, Eye, GitBranch, Globe, X } from 'lucide-react'
import { useTheme } from 'next-themes'

import { cn } from '@/lib/utils'

/*
 * Rich blocks inside agent replies, ported from Phoson-Desktop's artifact-block.tsx:
 * ```html fences render as a sandboxed preview and ```mermaid fences as diagrams.
 */

/** Theme mermaid was initialized with (it is global): avoids re-initializing on every render. */
let mermaidTheme: string | null = null

type ArtifactType = 'html' | 'mermaid'

const TYPE_CONFIG: Record<ArtifactType, { label: string; title: string; Icon: ComponentType<{ className?: string }>; headerCls: string; badgeCls: string }> = {
  html: {
    label: 'HTML',
    title: 'HTML artifact',
    Icon: Globe,
    headerCls: 'from-orange-500/[0.07] to-amber-500/[0.04] dark:from-orange-500/[0.12] dark:to-amber-500/[0.06] border-orange-500/20',
    badgeCls: 'bg-orange-500/10 text-orange-600 dark:text-orange-300 border-orange-500/25',
  },
  mermaid: {
    label: 'Diagram',
    title: 'Diagram artifact',
    Icon: GitBranch,
    headerCls: 'from-blue-500/[0.07] to-cyan-500/[0.04] dark:from-blue-500/[0.12] dark:to-cyan-500/[0.06] border-blue-500/20',
    badgeCls: 'bg-blue-500/10 text-blue-600 dark:text-blue-300 border-blue-500/25',
  },
}

const headerButton =
  'flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.07]'

function Dots() {
  return (
    <span className="phoson-dots" aria-hidden>
      <span>.</span>
      <span>.</span>
      <span>.</span>
    </span>
  )
}

function ArtifactCard({ type, headerActions, children }: { type: ArtifactType; headerActions?: ReactNode; children: ReactNode }) {
  const { label, Icon, headerCls, badgeCls } = TYPE_CONFIG[type]
  return (
    <div className="my-3 overflow-hidden rounded-xl border border-[var(--dashboard-border)] bg-[var(--dashboard-panel)] shadow-sm backdrop-blur-sm">
      <div className={cn('flex items-center justify-between border-b border-[var(--dashboard-border)] bg-gradient-to-r px-3.5 py-2', headerCls)}>
        <div className="flex items-center gap-2">
          <Icon className="size-3.5 text-muted-foreground" />
          <span className={cn('rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wider uppercase', badgeCls)}>{label}</span>
        </div>
        {headerActions && <div className="flex items-center gap-1">{headerActions}</div>}
      </div>
      {children}
    </div>
  )
}

/** Full-height panel sliding in from the right (full width on phones). */
function SidePanel({ open, onOpenChange, type, children }: { open: boolean; onOpenChange: (open: boolean) => void; type: ArtifactType; children: ReactNode }) {
  const { title, Icon, headerCls, badgeCls } = TYPE_CONFIG[type]
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className={cn(
            'fixed top-0 right-0 z-50 flex h-full w-full max-w-3xl flex-col sm:w-[58vw] sm:min-w-[380px]',
            'border-l border-[var(--dashboard-border)] bg-background shadow-2xl',
            'data-[state=open]:animate-in data-[state=open]:slide-in-from-right data-[state=open]:duration-300',
            'data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=closed]:duration-200',
          )}
        >
          <div className={cn('flex shrink-0 items-center justify-between border-b border-[var(--dashboard-border)] bg-gradient-to-r px-4 py-3', headerCls)}>
            <div className="flex items-center gap-2">
              <Icon className="size-4 text-muted-foreground" />
              <DialogPrimitive.Title className={cn('rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wider uppercase', badgeCls)}>{title}</DialogPrimitive.Title>
            </div>
            <DialogPrimitive.Close
              aria-label="Close"
              className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.07]"
            >
              <X className="size-4" />
            </DialogPrimitive.Close>
          </div>
          <div className="flex-1 overflow-hidden">{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/* ── HTML ─────────────────────────────────────────────────────────────── */

/**
 * Base styles injected into HTML artifacts. An iframe's canvas defaults to white
 * whatever the element's background, and the app's CSS variables do not exist inside it.
 */
function htmlArtifactBase(dark: boolean) {
  const bg = dark ? '#111112' : '#ffffff'
  const fg = dark ? '#f2f2f2' : '#0d0d0d'
  return `<style>html,body{margin:0;padding:0;background:${bg};color:${fg};font-family:inherit;font-size:13px;line-height:1.5}</style>`
}

/**
 * Model-written HTML runs only inside a sandboxed iframe: `allow-scripts` without
 * `allow-same-origin` gives it an opaque origin, so it cannot read the session
 * token, call the API as the user, navigate the app, or open popups.
 */
function SandboxedHtml({ doc, title, preview }: { doc: string; title: string; preview?: boolean }) {
  return (
    <iframe
      srcDoc={doc}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      className="h-full w-full border-0 bg-[var(--phoson-surface)]"
      style={preview ? { pointerEvents: 'none' } : undefined}
      tabIndex={preview ? -1 : undefined}
      title={title}
    />
  )
}

export function HtmlArtifact({ code, streaming = false }: { code: string; streaming?: boolean }) {
  const { resolvedTheme } = useTheme()
  const [panelOpen, setPanelOpen] = useState(false)
  const doc = htmlArtifactBase(resolvedTheme === 'dark') + code

  // While the fence still grows, every token would reload the iframe: show a placeholder until it ends.
  if (streaming) {
    return (
      <ArtifactCard type="html">
        <div className="relative flex items-center justify-center" style={{ height: 170 }}>
          <div className="phoson-shimmer pointer-events-none absolute inset-0 opacity-70" />
          <p className="relative text-[11px] tracking-wide text-muted-foreground">
            Building preview
            <Dots />
          </p>
        </div>
      </ArtifactCard>
    )
  }

  return (
    <>
      <ArtifactCard
        type="html"
        headerActions={
          <button type="button" onClick={() => setPanelOpen(true)} className={headerButton}>
            <Code2 className="size-3" />
            <span>Open</span>
          </button>
        }
      >
        <div className="relative" style={{ height: 170 }}>
          <SandboxedHtml doc={doc} title="HTML preview" preview />
          {/* The preview ignores clicks; the whole card opens the panel. */}
          <button type="button" onClick={() => setPanelOpen(true)} className="absolute inset-0 h-full w-full cursor-pointer bg-transparent" aria-label="Open HTML artifact" />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[var(--dashboard-panel)] to-transparent" />
        </div>
      </ArtifactCard>
      <SidePanel open={panelOpen} onOpenChange={setPanelOpen} type="html">
        <SandboxedHtml doc={doc} title="HTML artifact" />
      </SidePanel>
    </>
  )
}

/* ── Mermaid ──────────────────────────────────────────────────────────── */

/** Shown while the diagram code still streams in, or while mermaid loads and renders. */
function MermaidBuilding({ label = 'Building diagram' }: { label?: string }) {
  return (
    <div className="relative flex flex-col items-center justify-center gap-5 px-6 py-10 select-none" role="status">
      <div className="phoson-shimmer pointer-events-none absolute inset-0 opacity-70" />
      <div className="relative flex flex-col items-center gap-2" aria-hidden>
        <div className="h-8 w-24 animate-pulse rounded-lg border-2 border-blue-400/35 bg-blue-500/10" />
        <div className="h-5 w-px animate-pulse bg-gradient-to-b from-blue-400/35 to-violet-400/35" style={{ animationDelay: '150ms' }} />
        <div className="flex items-center gap-3">
          <div className="h-8 w-20 animate-pulse rounded-lg border-2 border-violet-400/35 bg-violet-500/10" style={{ animationDelay: '200ms' }} />
          <div className="h-px w-6 animate-pulse bg-violet-400/30" style={{ animationDelay: '300ms' }} />
          <div className="h-8 w-20 animate-pulse rounded-lg border-2 border-violet-400/35 bg-violet-500/10" style={{ animationDelay: '350ms' }} />
        </div>
        <div className="flex gap-[72px]">
          <div className="h-5 w-px animate-pulse bg-gradient-to-b from-violet-400/35 to-emerald-400/35" style={{ animationDelay: '400ms' }} />
          <div className="h-5 w-px animate-pulse bg-gradient-to-b from-violet-400/35 to-emerald-400/35" style={{ animationDelay: '500ms' }} />
        </div>
        <div className="flex items-center gap-3">
          <div className="h-8 w-20 animate-pulse rounded-lg border-2 border-emerald-400/35 bg-emerald-500/10" style={{ animationDelay: '550ms' }} />
          <div className="w-6" />
          <div className="h-8 w-20 animate-pulse rounded-lg border-2 border-emerald-400/35 bg-emerald-500/10" style={{ animationDelay: '650ms' }} />
        </div>
      </div>
      <p className="text-[11px] tracking-wide text-muted-foreground">
        {label}
        <Dots />
      </p>
    </div>
  )
}

function MermaidRenderer({ code }: { code: string }) {
  const { resolvedTheme } = useTheme()
  const id = useRef(`mermaid-${useId().replace(/:/g, '')}`)
  const [svg, setSvg] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let mounted = true
    setSvg('')
    setError(null)
    // Mermaid is large: it loads only when a reply contains a diagram.
    import('mermaid')
      .then(({ default: mermaid }) => {
        const theme = resolvedTheme === 'dark' ? 'dark' : 'default'
        if (mermaidTheme !== theme) {
          // "strict" escapes labels and disables click handlers and scripts in diagrams.
          mermaid.initialize({ startOnLoad: false, theme, securityLevel: 'strict', fontFamily: 'inherit' })
          mermaidTheme = theme
        }
        return mermaid.render(id.current, code)
      })
      .then(({ svg: rendered }) => mounted && setSvg(rendered))
      .catch((cause: unknown) => mounted && setError(cause instanceof Error ? cause.message : String(cause)))
    return () => {
      mounted = false
    }
  }, [code, resolvedTheme])

  if (error) return <p className="p-4 font-mono text-xs break-all text-danger">{error}</p>
  if (!svg) return <MermaidBuilding label="Rendering diagram" />
  // Mermaid's own output in strict mode (sanitized by mermaid with DOMPurify).
  return <div className="flex items-center justify-center overflow-auto p-6 [&_svg]:h-auto [&_svg]:max-w-full" dangerouslySetInnerHTML={{ __html: svg }} />
}

export function MermaidArtifact({ code, streaming }: { code: string; streaming?: boolean }) {
  const [showCode, setShowCode] = useState(false)
  return (
    <ArtifactCard
      type="mermaid"
      headerActions={
        !streaming && (
          <button type="button" onClick={() => setShowCode(value => !value)} className={headerButton} aria-pressed={showCode}>
            {showCode ? <Eye className="size-3" /> : <Code className="size-3" />}
            <span>{showCode ? 'Diagram' : 'Code'}</span>
          </button>
        )
      }
    >
      <div className="overflow-auto" style={{ maxHeight: 340 }}>
        {streaming ? (
          <MermaidBuilding />
        ) : showCode ? (
          <pre className="overflow-x-auto p-4 font-mono text-[12.5px] leading-relaxed whitespace-pre text-foreground/80">{code}</pre>
        ) : (
          <MermaidRenderer code={code} />
        )}
      </div>
    </ArtifactCard>
  )
}
