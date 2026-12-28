import type { ReactNode } from 'react'
import { Download, FileCode2, FileText, FileVideo, X } from 'lucide-react'

import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, type Attachment } from '@/lib/api'
import { formatBytes, useAttachmentBlob, useObjectUrl } from '@/features/files/file-data'
import { fileKind, type FileKind } from '@/features/files/file-kind'
import { useOpenFile } from '@/features/files/file-viewer'
import { HtmlCard } from '@/features/files/html-card'

export { formatBytes }

/* Files on chat messages: chips in the composer before sending, previews on sent messages. */

/** Adds files to the composer's list, refusing what the server would: returns the list and why any were left out. */
export function addFiles(current: File[], incoming: File[]): { files: File[]; problem: string } {
  const files = [...current]
  const problems: string[] = []
  for (const file of incoming) {
    if (file.size === 0) problems.push(`${file.name} is empty.`)
    else if (file.size > MAX_ATTACHMENT_BYTES) problems.push(`${file.name} is larger than 10 MB.`)
    else if (files.length >= MAX_ATTACHMENTS) {
      problems.push(`A message can carry at most ${MAX_ATTACHMENTS} files.`)
      break
    } else files.push(file)
  }
  return { files, problem: problems.join(' ') }
}

const isImage = (type: string) => /^image\/(png|jpe?g|gif|webp)$/.test(type)

function FileChip({ name, size, action, onOpen, kind }: { name: string; size: number; action?: ReactNode; onOpen?: () => void; kind?: FileKind }) {
  const Icon = kind === 'html' || kind === 'code' ? FileCode2 : kind === 'video' || kind === 'audio' ? FileVideo : FileText
  return (
    <span className="inline-flex max-w-full items-center gap-2 rounded-lg border border-[var(--dashboard-border)] bg-[var(--phoson-surface)] px-2.5 py-1.5 text-xs">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      {onOpen ? (
        <button type="button" onClick={onOpen} title={`Open ${name}`} className="min-w-0 truncate text-left underline-offset-2 hover:text-violet-soft hover:underline">
          {name}
        </button>
      ) : (
        <span className="min-w-0 truncate">{name}</span>
      )}
      <span className="shrink-0 text-muted-foreground">{formatBytes(size)}</span>
      {action}
    </span>
  )
}

/** A file on a sent message: images show in place, other files offer a download; a click opens the viewer. */
export function AttachmentPreview({ attachment }: { attachment: Attachment }) {
  const { blob, failed } = useAttachmentBlob(attachment.id)
  const url = useObjectUrl(blob)
  const openFile = useOpenFile()
  const kind = fileKind(attachment)
  if (kind === 'html') return <HtmlCard file={attachment} />
  if (kind === 'image' && url) {
    const image = <img src={url} alt={attachment.filename} className="max-h-52 max-w-full rounded-lg border border-[var(--dashboard-border)] object-contain" />
    return openFile ? (
      <button type="button" onClick={() => openFile(attachment)} title={`Open ${attachment.filename}`} className="block max-w-full cursor-zoom-in">
        {image}
      </button>
    ) : (
      <a href={url} target="_blank" rel="noreferrer" title={attachment.filename} className="block max-w-full">
        {image}
      </a>
    )
  }
  const chip = (
    <FileChip
      name={attachment.filename}
      size={attachment.size_bytes}
      kind={kind}
      onOpen={openFile && !failed ? () => openFile(attachment) : undefined}
      action={
        url ? (
          <a href={url} download={attachment.filename} aria-label={`Download ${attachment.filename}`} className="shrink-0 text-violet-soft hover:text-violet">
            <Download className="size-3.5" />
          </a>
        ) : failed ? (
          <span className="shrink-0 text-danger">unavailable</span>
        ) : null
      }
    />
  )
  if (kind !== 'video' || !url) return chip
  return (
    <span className="flex max-w-full flex-col items-start gap-1.5">
      <video src={url} controls preload="metadata" aria-label={attachment.filename} className="max-h-72 max-w-full rounded-lg border border-[var(--dashboard-border)]" />
      {chip}
    </span>
  )
}

function PendingThumb({ file }: { file: File }) {
  const url = useObjectUrl(file)
  return url ? <img src={url} alt="" className="size-6 shrink-0 rounded object-cover" /> : null
}

/** Files chosen in the composer, each removable until the message is sent. */
export function PendingFiles({ files, onRemove, disabled }: { files: File[]; onRemove: (index: number) => void; disabled?: boolean }) {
  if (!files.length) return null
  return (
    <ul aria-label="Files to send" className="flex flex-wrap gap-1.5 px-1 pb-1">
      {files.map((file, index) => (
        <li key={`${file.name}-${index}`} className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-[var(--dashboard-border)] bg-[var(--phoson-surface-2)] py-1 pl-1.5 pr-1 text-xs">
          {isImage(file.type) ? <PendingThumb file={file} /> : <FileText className="size-3.5 shrink-0 text-muted-foreground" />}
          <span className="min-w-0 max-w-48 truncate">{file.name}</span>
          <span className="shrink-0 text-muted-foreground">{formatBytes(file.size)}</span>
          <button
            type="button"
            onClick={() => onRemove(index)}
            disabled={disabled}
            aria-label={`Remove ${file.name}`}
            className="grid size-5 place-items-center rounded text-muted-foreground dashboard-hover hover:text-foreground disabled:opacity-50"
          >
            <X className="size-3" />
          </button>
        </li>
      ))}
    </ul>
  )
}
