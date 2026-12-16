import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Code2, Download, Eye, FileQuestion, Loader2, X } from 'lucide-react'

import { CodeBlock } from '@/components/beui/code-block'
import { Markdown } from '@/components/markdown'
import { formatBytes, useAttachmentBlob, useObjectUrl } from './file-data'
import type { Attachment } from '@/lib/api'
import { cn } from '@/lib/utils'
import { fileKind, fileLanguage, type FileKind } from './file-kind'

/*
 * A side panel that shows a file from the chat: HTML runs in a sandboxed frame, code
 * and text are highlighted, markdown renders, and images, video, audio and PDFs use the
 * browser's own viewers. Anything else offers a download.
 */

const OpenFileContext = createContext<((file: Attachment) => void) | null>(null)

/** Opens a file in the viewer; null outside a FileViewerProvider. */
export function useOpenFile() {
  return useContext(OpenFileContext)
}

export function FileViewerProvider({ children }: { children: ReactNode }) {
  const [file, setFile] = useState<Attachment | null>(null)
  const open = useCallback((next: Attachment) => setFile(next), [])
  return (
    <OpenFileContext.Provider value={open}>
      {children}
      <FileViewer file={file} onClose={() => setFile(null)} />
    </OpenFileContext.Provider>
  )
}

// Text past this size shows plain: highlighting it would stall the page.
const HIGHLIGHT_LIMIT = 200_000
const TEXT_LIMIT = 2_000_000

const KIND_LABEL: Record<FileKind, string> = {
  image: 'Image', video: 'Video', audio: 'Audio', pdf: 'PDF', html: 'HTML', markdown: 'Markdown', code: 'Code', other: 'File',
}

const headerButton =
  'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-black/[0.05] hover:text-foreground dark:hover:bg-white/[0.07]'

function useText(blob: Blob | null) {
  const [text, setText] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    setText(null)
    if (blob) void blob.slice(0, TEXT_LIMIT).text().then(value => alive && setText(value))
    return () => {
      alive = false
    }
  }, [blob])
  return text
}

/**
 * Agent-written HTML runs in a sandboxed frame: `allow-scripts` without `allow-same-origin`
 * gives it an opaque origin, so it cannot read the session, call the API as the user, or
 * navigate the app. Forms and popups stay off.
 */
function HtmlFrame({ html, title }: { html: string; title: string }) {
  return <iframe srcDoc={html} sandbox="allow-scripts" referrerPolicy="no-referrer" className="h-full w-full border-0 bg-white" title={title} />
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
  const text = useText(kind === 'html' || kind === 'markdown' || kind === 'code' ? blob : null)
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
  const truncated = blob.size > TEXT_LIMIT
  if (kind === 'html' && !source) return <HtmlFrame html={text} title={file.filename} />
  if (kind === 'markdown' && !source) {
    return (
      <div className="h-full overflow-auto px-6 py-5 text-[0.9375rem]">
        <Markdown content={text} />
      </div>
    )
  }
  return <TextView text={text} file={file} truncated={truncated} />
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

function ViewerContent({ file }: { file: Attachment }) {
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
        <DialogPrimitive.Title className="min-w-0 truncate font-mono text-[0.8125rem]">{file.filename}</DialogPrimitive.Title>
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
          <DialogPrimitive.Close aria-label="Close" className={headerButton}>
            <X className="size-4" />
          </DialogPrimitive.Close>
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

function FileViewer({ file, onClose }: { file: Attachment | null; onClose: () => void }) {
  return (
    <DialogPrimitive.Root open={file !== null} onOpenChange={open => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className={cn(
            'fixed top-0 right-0 z-50 flex h-full w-full max-w-4xl flex-col sm:w-[62vw] sm:min-w-[420px]',
            'border-l border-[var(--dashboard-border)] bg-background shadow-2xl',
            'data-[state=open]:animate-in data-[state=open]:slide-in-from-right data-[state=open]:duration-300',
            'data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=closed]:duration-200',
          )}
        >
          {/* Keyed by file: switching files starts from the preview, not the last file's source view. */}
          {file && <ViewerContent key={file.id} file={file} />}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
