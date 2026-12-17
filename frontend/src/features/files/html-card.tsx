import { useEffect, useState } from 'react'
import { Globe, Maximize2 } from 'lucide-react'

import type { Attachment } from '@/lib/api'
import { useAttachmentBlob } from './file-data'
import { useOpenFile } from './file-viewer'
import { htmlDocument, MAX_HTML_BYTES } from './html-document'

/*
 * An HTML file in the chat, rendered: a live preview that opens the file viewer. The page
 * runs in a sandboxed frame (opaque origin, no session or API access) and ignores clicks
 * in the preview, so the card itself is the way in.
 */
export function HtmlCard({ file }: { file: Attachment }) {
  const { blob, failed } = useAttachmentBlob(file.id)
  const [html, setHtml] = useState<string | null>(null)
  const openFile = useOpenFile()
  useEffect(() => {
    let alive = true
    if (blob) void blob.slice(0, MAX_HTML_BYTES).text().then(text => alive && setHtml(htmlDocument(text)))
    return () => {
      alive = false
    }
  }, [blob])
  return (
    <div className="my-2 w-full max-w-xl overflow-hidden rounded-xl border border-[var(--dashboard-border)] bg-[var(--dashboard-panel)]">
      <div className="flex items-center gap-2 border-b border-[var(--dashboard-border)] px-3 py-1.5 text-xs">
        <Globe className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate font-mono">{file.filename}</span>
        {openFile && (
          <button type="button" onClick={() => openFile(file)} className="ml-auto inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:text-foreground">
            <Maximize2 className="size-3" /> Open
          </button>
        )}
      </div>
      <div className="relative h-56 bg-white">
        {failed ? (
          <p className="p-4 text-xs text-danger">This file is no longer available.</p>
        ) : html !== null ? (
          <iframe srcDoc={html} sandbox="allow-scripts" referrerPolicy="no-referrer" title={`Preview of ${file.filename}`} tabIndex={-1} className="pointer-events-none h-full w-full border-0" />
        ) : null}
        {openFile && <button type="button" onClick={() => openFile(file)} aria-label={`Open ${file.filename}`} className="absolute inset-0 cursor-pointer bg-transparent" />}
      </div>
    </div>
  )
}
