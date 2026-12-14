import { useEffect, useState } from 'react'
import { Download, Folder, FolderOpen, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ApiError, getSandboxFileBlob, listSandboxFiles, type SandboxEntry } from '@/lib/api'
import { useBlobUrl } from './use-blob-url'

const isImagePath = (path: string) => /\.(png|jpe?g|gif|webp)$/i.test(path)

const baseName = (path: string) => path.split('/').at(-1) || path

const formatBytes = (bytes: number | null) => (bytes === null ? '' : bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`)

function SandboxThumb({ path }: { path: string }) {
  const url = useBlobUrl(() => getSandboxFileBlob(path), [path])
  if (!url) return null
  return <img src={url} alt={path} className="size-9 shrink-0 rounded border border-[var(--dashboard-border)] object-cover" />
}

async function downloadSandboxFile(path: string) {
  const blob = await getSandboxFileBlob(path)
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = baseName(path)
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Browser over the agent's sandbox home: navigate folders, preview images, download files. */
export function SandboxFilesPanel({ onClose }: { onClose: () => void }) {
  const [path, setPath] = useState('.')
  const [entries, setEntries] = useState<SandboxEntry[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    setError('')
    listSandboxFiles(path)
      .then(data => {
        if (alive) setEntries(data.entries)
      })
      .catch((caught: unknown) => {
        if (alive) setError(caught instanceof ApiError ? caught.message : 'Could not list sandbox files.')
      })
    return () => {
      alive = false
    }
  }, [path])

  const parent = path.includes('/') ? path.split('/').slice(0, -1).join('/') || '.' : '.'

  return (
    <div className="rounded-[var(--radius)] border border-[var(--dashboard-border)] bg-[var(--phoson-surface)] p-3" aria-label="Sandbox files">
      <div className="flex items-center gap-2 text-xs font-medium">
        <FolderOpen className="size-3.5 text-violet" />
        <span>Sandbox files</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[0.68rem] text-muted-foreground" title={path}>
          /home/phos{path === '.' ? '' : `/${path}`}
        </span>
        <Button variant="ghost" size="icon" className="size-6 shrink-0" onClick={onClose} aria-label="Close sandbox files">
          <X className="size-3.5" />
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger">
          {error}
        </p>
      )}
      <div className="mt-2 flex max-h-56 flex-col gap-0.5 overflow-y-auto">
        {path !== '.' && (
          <button type="button" className="flex items-center gap-2 rounded px-1.5 py-1 text-left text-xs text-muted-foreground dashboard-hover" onClick={() => setPath(parent)}>
            <Folder className="size-3.5 shrink-0" /> ..
          </button>
        )}
        {entries.map(entry =>
          entry.is_dir ? (
            <button key={entry.path} type="button" className="flex items-center gap-2 rounded px-1.5 py-1 text-left text-xs dashboard-hover" onClick={() => setPath(entry.path)}>
              <Folder className="size-3.5 shrink-0 text-violet-soft" />
              <span className="truncate">{baseName(entry.path)}</span>
            </button>
          ) : (
            <div key={entry.path} className="flex items-center gap-2 px-1.5 py-1 text-xs">
              {isImagePath(entry.path) ? (
                <SandboxThumb path={entry.path} />
              ) : (
                <span className="size-9 shrink-0" aria-hidden />
              )}
              <span className="min-w-0 flex-1 truncate" title={entry.path}>
                {baseName(entry.path)}
              </span>
              <span className="shrink-0 text-muted-foreground">{formatBytes(entry.size_bytes)}</span>
              <Button variant="ghost" size="icon" className="size-6 shrink-0" aria-label={`Download ${entry.path}`} onClick={() => void downloadSandboxFile(entry.path).catch(() => setError('Download failed.'))}>
                <Download className="size-3.5" />
              </Button>
            </div>
          ),
        )}
        {entries.length === 0 && !error && <p className="px-1.5 py-2 text-xs text-muted-foreground">This folder is empty.</p>}
      </div>
    </div>
  )
}
