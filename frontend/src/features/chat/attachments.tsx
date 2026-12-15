import { useEffect, useState, type ReactNode } from 'react'
import { Download, FileText, X } from 'lucide-react'

import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, getAttachmentBlob, type Attachment } from '@/lib/api'

/* Files on chat messages: chips in the composer before sending, previews on sent messages. */

export const formatBytes = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`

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

/** An object URL for a blob, revoked when the component unmounts or the blob changes. */
function useObjectUrl(blob: Blob | null) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!blob) return setUrl(null)
    const created = URL.createObjectURL(blob)
    setUrl(created)
    return () => URL.revokeObjectURL(created)
  }, [blob])
  return url
}

/** A sent attachment's bytes, loaded once with the session token. */
function useAttachmentBlob(id: number) {
  const [blob, setBlob] = useState<Blob | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    getAttachmentBlob(id)
      .then(loaded => alive && setBlob(loaded))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [id])
  return { blob, failed }
}

const isImage = (type: string) => /^image\/(png|jpe?g|gif|webp)$/.test(type)

function FileChip({ name, size, action }: { name: string; size: number; action?: ReactNode }) {
  return (
    <span className="inline-flex max-w-full items-center gap-2 rounded-lg border border-[var(--dashboard-border)] bg-[var(--phoson-surface)] px-2.5 py-1.5 text-xs">
      <FileText className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{name}</span>
      <span className="shrink-0 text-muted-foreground">{formatBytes(size)}</span>
      {action}
    </span>
  )
}

/** A file on a sent message: images show in place, other files offer a download. */
export function AttachmentPreview({ attachment }: { attachment: Attachment }) {
  const { blob, failed } = useAttachmentBlob(attachment.id)
  const url = useObjectUrl(blob)
  if (isImage(attachment.mime_type) && url) {
    return (
      <a href={url} target="_blank" rel="noreferrer" title={attachment.filename} className="block max-w-full">
        <img src={url} alt={attachment.filename} className="max-h-52 max-w-full rounded-lg border border-[var(--dashboard-border)] object-contain" />
      </a>
    )
  }
  return (
    <FileChip
      name={attachment.filename}
      size={attachment.size_bytes}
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
