import { useEffect, useState } from 'react'

/** Fetches an authenticated binary (attachment or sandbox file) as an object URL. */
export function useBlobUrl(load: () => Promise<Blob>, deps: unknown[]): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    let created: string | null = null
    load()
      .then(blob => {
        if (!alive) return
        created = URL.createObjectURL(blob)
        setUrl(created)
      })
      .catch(() => {
        if (alive) setUrl(null)
      })
    return () => {
      alive = false
      if (created) URL.revokeObjectURL(created)
    }
    // Loaders are recreated per render; identity is keyed by the caller's deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return url
}
