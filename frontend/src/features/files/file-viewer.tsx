import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Code2, Download, Eye, FileQuestion, Loader2, X } from 'lucide-react'

import { CodeBlock } from '@/components/beui/code-block'
import { Markdown } from '@/components/markdown'
import { formatBytes, useAttachmentBlob, useObjectUrl } from './file-data'
import type { Attachment } from '@/lib/api'
import { cn } from '@/lib/utils'
import { fileKind, fileLanguage, type FileKind } from './file-kind'
import { htmlDocument, MAX_HTML_BYTES } from './html-document'
import { SpreadsheetView } from './spreadsheet'

/*
 * A panel beside the conversation that shows a file from the chat, so both stay in
 * view: HTML renders in a sandboxed frame, CSV and XLSX in a spreadsheet grid, code and
 * text are highlighted, markdown renders, and images, video, audio and PDFs use the
 * browser's own viewers. Anything else offers a download. On narrow screens the panel
 * covers the page instead.
 */

type Viewer = { file: Attachment | null; open: (file: Attachment) => void; close: () => void }

const ViewerContext = createContext<Viewer | null>(null)

/** Opens a file in the viewer; null outside a FileViewerProvider. */
export function useOpenFile() {
  return useContext(ViewerContext)?.open ?? null
}

/** Holds the open file; `resetKey` closes it when it changes, e.g. on leaving the conversation. */
export function FileViewerProvider({ children, resetKey }: { children: ReactNode; resetKey?: string }) {
  const [file, setFile] = useState<Attachment | null>(null)
  const open = useCallback((next: Attachment) => setFile(next), [])
  const close = useCallback(() => setFile(null), [])
  useEffect(() => setFile(null), [resetKey])
  const value = useMemo(() => ({ file, open, close }), [file, open, close])
  return <ViewerContext.Provider value={value}>{children}</ViewerContext.Provider>
}

// Text past this size shows plain: highlighting it would stall the page.
const HIGHLIGHT_LIMIT = 200_000
const TEXT_LIMIT = 2_000_000

const KIND_LABEL: Record<FileKind, string> = {
  image: 'Image', video: 'Video', audio: 'Audio', pdf: 'PDF', html: 'HTML', markdown: 'Markdown', sheet: 'Sheet', code: 'Code', other: 'File',
}

const headerButton =
  'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.07]'

function useText(blob: Blob | null, limit: number) {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    setText(null)
    if (blob) void blob.slice(0, limit).text().then(value => alive && setText(value))
    return () => {
      alive = false
    }
  }, [blob, limit])
  return text
}

/**
 * Agent-written HTML runs in a sandboxed frame: `allow-scripts` without `allow-same-origin`
 * gives it an opaque origin, so it cannot read the session, call the API as the user, or
 * navigate the app. Forms and popups stay off.
 */
function HtmlFrame({ html, title }: { html: string; title: string }) {
  return <iframe srcDoc={htmlDocument(html)} sandbox="allow-scripts" referrerPolicy="no-referrer" className="h-full w-full border-0 bg-white" title={title} />
}

function TextView({ text, file, truncated }: { text: string; file: Attachment; truncated: boolean }) {
  return (
    <div className="h-full overflow-auto p-4">
      {truncated && <p className="mb-2 text-xs text-muted-foreground">Showing the first {formatBytes(TEXT_LIMIT)}; download the file for the rest.</p>}
      {text.length <= HIGHLIGHT_LIMIT ? (
        <CodeBlock code={text} language={fileLanguage(file.filename)} filename={file.filename} maxHeight={100_000} />
      ) : (
        <pre className="rounded-lg border border-[var(--dashboard-border)] p-3 font-mono text-xs whitespace-pre">{text}</pre>
      )}
    </div>
  )
}

function Body({ file, kind, blob, url, source }: { file: Attachment; kind: FileKind; blob: Blob; url: string; source: boolean }) {
  // A page cut short would break its scripts: HTML is read whole; source views stay bounded.
  const text = useText(kind === 'html' || kind === 'markdown' || kind === 'code' ? blob : null, kind === 'html' ? MAX_HTML_BYTES : TEXT_LIMIT)
  if (kind === 'image') {
    return (
      <div className="flex h-full items-center justify-center overflow-auto p-4">
        <img src={url} alt={file.filename} className="max-h-full max-w-full rounded-lg object-contain" />
      </div>
    )
  }
  if (kind === 'video') {
    return (
      <div className="flex h-full items-center justify-center bg-black/90 p-4">
        <video src={url} controls className="max-h-full max-w-full" aria-label={file.filename} />
      </div>
    )
  }
  if (kind === 'audio') {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <audio src={url} controls className="w-full max-w-md" aria-label={file.filename} />
      </div>
    )
  }
  if (kind === 'pdf') return <PdfFrame blob={blob} title={file.filename} />
  if (kind === 'sheet') return <SpreadsheetView file={file} blob={blob} />
  if (kind === 'other') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
        <FileQuestion className="size-6" />
        <p>No preview for this kind of file.</p>
        <a href={url} download={file.filename} className="text-violet-soft underline underline-offset-2 hover:text-violet">
          Download {file.filename}
        </a>
      </div>
    )
  }
  if (text === null) return <Loading />
  if (kind === 'html' && !source) return <HtmlFrame html={text} title={file.filename} />
  const shown = text.length > TEXT_LIMIT ? text.slice(0, TEXT_LIMIT) : text
  const truncated = blob.size > TEXT_LIMIT
  if (kind === 'markdown' && !source) {
    return (
      <div className="h-full overflow-auto px-6 py-5 text-[0.9375rem]">
        <Markdown content={text} />
      </div>
    )
  }
  return <TextView text={shown} file={file} truncated={truncated} />
}

/** The browser's PDF viewer, on a copy of the bytes typed as PDF whatever the file claimed. */
function PdfFrame({ blob, title }: { blob: Blob; title: string }) {
  const [pdf] = useState(() => new Blob([blob], { type: 'application/pdf' }))
  const url = useObjectUrl(pdf)
  return url ? <iframe src={url} className="h-full w-full border-0" title={title} /> : <Loading />
}

function Loading() {
  return (
    <div role="status" className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
      <Loader2 className="size-4 animate-spin" /> Loading file…
    </div>
  )
}

function ViewerContent({ file, onClose }: { file: Attachment; onClose: () => void }) {
  const kind = fileKind(file)
  const { blob, failed } = useAttachmentBlob(file.id)
  const url = useObjectUrl(blob)
  const [source, setSource] = useState(false)
  const previewable = kind === 'html' || kind === 'markdown'
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-[var(--dashboard-border)] px-4 py-2.5">
        <span className="rounded-full border border-[var(--dashboard-border)] px-2 py-0.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
          {KIND_LABEL[kind]}
        </span>
        <h2 className="min-w-0 truncate font-mono text-[0.8125rem]">{file.filename}</h2>
        <span className="shrink-0 text-xs text-muted-foreground">{formatBytes(file.size_bytes)}</span>
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
          {previewable && (
            <button type="button" onClick={() => setSource(value => !value)} className={headerButton} aria-pressed={source}>
              {source ? <Eye className="size-3.5" /> : <Code2 className="size-3.5" />}
              {source ? 'Preview' : 'Source'}
            </button>
          )}
          {url && (
            <a href={url} download={file.filename} className={headerButton} aria-label={`Download ${file.filename}`}>
              <Download className="size-3.5" />
            </a>
          )}
          <button type="button" onClick={onClose} aria-label="Close file" className={headerButton}>
            <X className="size-4" />
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {failed ? (
          <p role="alert" className="p-6 text-sm text-danger">
            This file is no longer available.
          </p>
        ) : blob && url ? (
          <Body file={file} kind={kind} blob={blob} url={url} source={source} />
        ) : (
          <Loading />
        )}
      </div>
    </>
  )
}

const WIDTH_KEY = 'phoson.fileViewer.width'
const MIN_WIDTH = 360
// The conversation keeps at least this much room beside the panel.
const MIN_CONVERSATION = 420

function savedWidth() {
  let saved = NaN
  try {
    saved = Number(localStorage.getItem(WIDTH_KEY))
  } catch {
    // Storage is blocked: use the default width.
  }
  return Number.isFinite(saved) && saved >= MIN_WIDTH ? saved : Math.round(window.innerWidth * 0.45)
}

const clampWidth = (width: number) => Math.max(MIN_WIDTH, Math.min(width, window.innerWidth - MIN_CONVERSATION))

/** The open file beside the conversation, resizable from its left edge; place it next to the page's main area. */
export function FileViewerPanel() {
  const viewer = useContext(ViewerContext)
  const [width, setWidth] = useState(savedWidth)
  const [dragging, setDragging] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const file = viewer?.file ?? null

  useEffect(() => {
    if (file) panel.current?.focus()
  }, [file])

  useEffect(() => {
    if (!dragging) return
    const move = (event: PointerEvent) => setWidth(clampWidth(window.innerWidth - event.clientX))
    const stop = () => setDragging(false)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
    }
  }, [dragging])

  useEffect(() => {
    if (dragging) return
    try {
      localStorage.setItem(WIDTH_KEY, String(width))
    } catch {
      // Storage is blocked or full: the width lasts until the page reloads.
    }
  }, [dragging, width])

  if (!viewer || !file) return null
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="File viewer"
      onKeyDown={event => {
        if (event.key === 'Escape') viewer.close()
      }}
      style={{ '--viewer-width': `${clampWidth(width)}px` } as CSSProperties}
      className={cn(
        'phoson-step-in flex min-h-0 flex-col bg-background outline-none',
        // Beside the conversation on wide screens; over the page on narrow ones.
        'fixed inset-0 z-50 lg:relative lg:inset-auto lg:z-auto lg:w-[var(--viewer-width)] lg:shrink-0 lg:border-l lg:border-[var(--dashboard-border)]',
      )}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the file viewer"
        onPointerDown={event => {
          event.preventDefault()
          setDragging(true)
        }}
        className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize hover:bg-violet/30 lg:block"
      />
      {/* While resizing, frames would swallow the pointer: keep it on the page. */}
      <div className={cn('flex min-h-0 flex-1 flex-col', dragging && 'pointer-events-none select-none')}>
        {/* Keyed by file: switching files starts from the preview, not the last file's source view. */}
        <ViewerContent key={file.id} file={file} onClose={viewer.close} />
      </div>
    </aside>
  )
}
