import { useEffect, useState } from 'react'
import { Globe, X } from 'lucide-react'

import { getBrowserView, type BrowserView } from '@/lib/api'
import type { ReplyPart } from './reply-parts'

/* What the agent's browser shows, beside the chat, updated after each step it takes. */

/** How long an earlier capture of a step stays before the next one. */
const FRAME_MS = 1200

const BROWSER_TOOLS = new Set(['browser', 'browser_interact'])

/** How many browser steps the reply in progress has finished. */
export const browserSteps = (parts: ReplyPart[] | undefined) =>
  (parts ?? []).filter(part => part.kind === 'tool' && BROWSER_TOOLS.has(part.tool.tool) && part.tool.status === 'completed').length

export function BrowserLive({ conversationId, steps }: { conversationId: number; steps: number }) {
  const [view, setView] = useState<BrowserView | null>(null)
  const [frame, setFrame] = useState(0)

  // A new step asks again; once the reply ends the last one stays until closed.
  useEffect(() => {
    if (!steps) return
    const controller = new AbortController()
    getBrowserView(conversationId, controller.signal)
      .then(found => {
        if (!found?.frames.length) return
        setFrame(0)
        setView(found)
      })
      // The view is an extra: the chat goes on without it.
      .catch(() => {})
    return () => controller.abort()
  }, [conversationId, steps])

  useEffect(() => {
    if (!view || frame >= view.frames.length - 1) return
    const timer = window.setTimeout(() => setFrame(current => current + 1), FRAME_MS)
    return () => window.clearTimeout(timer)
  }, [view, frame])

  if (!view) return null
  return (
    <aside aria-label="Agent's browser" className="shrink-0 border-t border-[var(--phoson-hairline)] p-3 lg:w-[28rem] lg:border-t-0 lg:border-l">
      <div className="mb-2 flex items-center gap-2 text-xs">
        <Globe className="size-3.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{view.title || 'Browser'}</p>
          <p className="truncate text-[0.68rem] text-muted-foreground">{view.url}</p>
        </div>
        <button type="button" onClick={() => setView(null)} aria-label="Close the browser view" className="text-muted-foreground hover:text-foreground">
          <X className="size-3.5" />
        </button>
      </div>
      <img
        src={`data:image/jpeg;base64,${view.frames[Math.min(frame, view.frames.length - 1)]}`}
        alt={`The agent's browser on ${view.title || view.url}`}
        className="mx-auto max-h-[30vh] w-full rounded-md border border-[var(--phoson-hairline)] object-contain lg:max-h-none"
      />
    </aside>
  )
}
