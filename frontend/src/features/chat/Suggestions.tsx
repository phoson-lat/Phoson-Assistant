import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { Lightbulb, Repeat } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { acceptSuggestion, ApiError, dismissSuggestion, generateSuggestions, listSuggestions, type Suggestion, type Suggestions } from '@/lib/api'
import { useConversations } from '@/lib/conversations'
import { ErrorText } from '@/components/ui/error-text'

const POLL_MS = 3000
const message = (cause: unknown) => (cause instanceof ApiError ? cause.message : 'Something went wrong. Try again.')

/** What the agent proposes, on the empty chat: nothing runs until one is accepted. */
export function SuggestionCards({ canRun }: { canRun: boolean }) {
  const navigate = useNavigate()
  const { add } = useConversations()
  const [data, setData] = useState<Suggestions | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // A run that was asked for here and ended with nothing new.
  const [asked, setAsked] = useState(false)
  // Counts decisions, so a reply asked for before one cannot bring its card back.
  const decisions = useRef(0)

  useEffect(() => {
    // The chat works without suggestions, so failing to load them is not worth a message.
    listSuggestions().then(setData, () => {})
  }, [])

  useEffect(() => {
    if (!data?.generating) return
    const timer = window.setTimeout(() => {
      const before = decisions.current
      // After a decision or a failed request, the same data starts the next wait.
      listSuggestions().then(
        next => setData(current => (before === decisions.current ? next : current && { ...current })),
        () => setData(current => current && { ...current }),
      )
    }, POLL_MS)
    return () => window.clearTimeout(timer)
  }, [data])

  if (!data) return null

  async function act(work: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await work()
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }

  const without = (id: number) => {
    decisions.current += 1
    setData(current => current && { ...current, items: current.items.filter(item => item.id !== id) })
  }

  const accept = (item: Suggestion) => act(async () => {
    // An automation is saved by the user in the task form, which marks it accepted.
    if (item.kind === 'automation') return void navigate('/tasks', { state: { suggestion: item } })
    const { conversation_id } = await acceptSuggestion(item.id)
    without(item.id)
    const now = new Date().toISOString()
    add({ id: conversation_id, title: item.title, createdAt: now, updatedAt: now })
    navigate(`/chat/${conversation_id}`)
  })

  const dismiss = (item: Suggestion) => act(async () => {
    await dismissSuggestion(item.id)
    without(item.id)
  })

  return (
    <section aria-label="Suggestions" className="w-full max-w-lg space-y-2 text-left">
      {data.items.map(item => (
        <article key={item.id} className="dashboard-panel rounded-xl border px-3 py-2.5">
          <div className="flex items-start gap-2">
            {item.kind === 'automation' ? <Repeat className="mt-0.5 size-3.5 shrink-0 text-violet-soft" /> : <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-violet-soft" />}
            <div className="min-w-0 flex-1">
              <h2 className="text-compact font-medium">{item.title}</h2>
              <p className="text-xs text-muted-foreground">{item.reason}</p>
              <p className="mt-1 text-2xs whitespace-pre-wrap text-muted-foreground/80">{item.request}</p>
            </div>
          </div>
          <div className="mt-2 flex justify-end gap-1.5">
            <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={busy} onClick={() => void dismiss(item)}>Dismiss</Button>
            <Button size="sm" className="h-7 text-xs" disabled={busy || (item.kind === 'action' && !canRun)} onClick={() => void accept(item)}>
              {item.kind === 'automation' ? 'Review' : 'Accept'}
            </Button>
          </div>
        </article>
      ))}
      <div className="flex justify-center">
        <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" disabled={busy || data.generating || !canRun}
          onClick={() => void act(async () => { setData(await generateSuggestions()); setAsked(true) })}>
          <Lightbulb />
          {data.generating ? 'Looking for ideas…' : 'Suggest something'}
        </Button>
      </div>
      {asked && !data.generating && data.items.length === 0 && (
        <p role="status" className="text-center text-xs text-muted-foreground">
          {data.failed ? 'Your agent could not look for ideas. Try again.' : 'Nothing worth suggesting yet.'}
        </p>
      )}
      {error && <ErrorText className="text-center">{error}</ErrorText>}
    </section>
  )
}
