import { useMemo, type ReactNode } from 'react'
import { FileText, Loader2 } from 'lucide-react'

import { LocalFilesContext, type LocalFiles } from '@/components/markdown/local-files'
import type { Attachment } from '@/lib/api'
import { useAttachmentBlob, useObjectUrl } from './file-data'
import { fileKind } from './file-kind'
import { useOpenFile } from './file-viewer'
import { HtmlCard } from './html-card'

/*
 * Shows the sandbox files a reply names in markdown, ![chart](viz/chart.png) or
 * [data](out/data.csv), with the files shared in the conversation: the agent's by the
 * path they came from, the user's uploads by where the worker put them in the sandbox.
 */

export function fileIndex(files: Attachment[]) {
  const index = new Map<string, Attachment>()
  for (const file of files) {
    index.set(file.source_path || `attachments/${file.id}/${file.filename}`, file)
  }
  return index
}

function InlineImage({ file, alt }: { file: Attachment; alt?: string }) {
  const { blob, failed } = useAttachmentBlob(file.id)
  const url = useObjectUrl(blob)
  const openFile = useOpenFile()
  if (failed) return <span className="text-xs text-muted-foreground">{alt || file.filename} (unavailable)</span>
  if (!url) {
    return (
      <span role="status" className="my-2 inline-flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" /> {alt || file.filename}
      </span>
    )
  }
  const image = <img src={url} alt={alt || file.filename} className="my-2 max-h-[420px] max-w-full rounded-xl border border-border/50 object-contain dark:border-white/[0.06]" />
  return openFile ? (
    <button type="button" onClick={() => openFile(file)} title={`Open ${file.filename}`} className="block max-w-full cursor-zoom-in">
      {image}
    </button>
  ) : (
    image
  )
}

function InlineMedia({ file, alt }: { file: Attachment; alt?: string }) {
  const { blob } = useAttachmentBlob(file.id)
  const url = useObjectUrl(blob)
  if (!url) return null
  return fileKind(file) === 'video' ? (
    <video src={url} controls className="my-2 max-h-[420px] max-w-full rounded-xl" aria-label={alt || file.filename} />
  ) : (
    <audio src={url} controls className="my-2 w-full max-w-md" aria-label={alt || file.filename} />
  )
}

function FileLink({ file, children }: { file: Attachment; children: ReactNode }) {
  const openFile = useOpenFile()
  return (
    <button
      type="button"
      onClick={() => openFile?.(file)}
      title={`Open ${file.filename}`}
      className="inline-flex items-baseline gap-1 text-violet underline-offset-3 hover:text-violet-soft hover:underline"
    >
      <FileText className="size-3.5 shrink-0 self-center" />
      {children}
    </button>
  )
}

function Unshared({ label, path, waiting }: { label: ReactNode; path: string; waiting: boolean }) {
  return (
    <span
      title={waiting ? `${path} shows once the reply is saved` : `${path} was not shared to the chat`}
      className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-dashed border-[var(--dashboard-border)] px-2 py-0.5 align-middle text-xs text-muted-foreground"
    >
      {waiting ? <Loader2 className="size-3 shrink-0 animate-spin" /> : <FileText className="size-3 shrink-0" />}
      <span className="min-w-0 truncate">{label}</span>
    </span>
  )
}

/** Lets the replies inside show the files they name; `waiting` while the reply that names them is still being written. */
export function ReplyFilesProvider({ files, waiting = false, children }: { files: Attachment[]; waiting?: boolean; children: ReactNode }) {
  const value = useMemo<LocalFiles>(() => {
    const index = fileIndex(files)
    return {
      image: (path, alt) => {
        const file = index.get(path)
        if (!file) return <Unshared label={alt || path} path={path} waiting={waiting} />
        const kind = fileKind(file)
        if (kind === 'image') return <InlineImage file={file} alt={alt} />
        if (kind === 'video' || kind === 'audio') return <InlineMedia file={file} alt={alt} />
        if (kind === 'html') return <HtmlCard file={file} />
        return <FileLink file={file}>{alt || file.filename}</FileLink>
      },
      link: (path, children) => {
        const file = index.get(path)
        return file ? <FileLink file={file}>{children}</FileLink> : <Unshared label={children} path={path} waiting={waiting} />
      },
    }
  }, [files, waiting])
  return <LocalFilesContext.Provider value={value}>{children}</LocalFilesContext.Provider>
}
