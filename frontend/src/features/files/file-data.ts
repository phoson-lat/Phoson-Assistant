import { useEffect, useState } from 'react'

import { getAttachmentBlob } from '@/lib/api'

/* The bytes of files in the chat, shared by previews and the file viewer. */

export const formatBytes = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`

/** An object URL for a blob, revoked when the component unmounts or the blob changes. */
export function useObjectUrl(blob: Blob | null) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!blob) return setUrl(null)
    const created = URL.createObjectURL(blob)
    setUrl(created)
    return () => URL.revokeObjectURL(created)
  }, [blob])
  return url
}

// Sent files never change: their bytes are fetched once and shared by previews and the viewer.
const blobs = new Map<number, Promise<Blob>>()

function loadBlob(id: number) {
  let pending = blobs.get(id)
  if (!pending) {
    pending = getAttachmentBlob(id)
    // A failure is not remembered, so the file can load later.
    pending.catch(() => blobs.delete(id))
    blobs.set(id, pending)
  }
  return pending
}

/** A sent attachment's bytes, loaded once with the session token. */
export function useAttachmentBlob(id: number) {
  const [blob, setBlob] = useState<Blob | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    setBlob(null)
    setFailed(false)
    loadBlob(id)
      .then(loaded => alive && setBlob(loaded))
      .catch(() => alive && setFailed(true))
    return () => {
      alive = false
    }
  }, [id])
  return { blob, failed }
}
