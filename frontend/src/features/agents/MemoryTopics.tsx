import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { getMemoryHistory, getMemoryTopics, saveMemoryTopic, undoMemoryChange, type MemoryChange, type MemoryTopic } from '@/lib/api'
import { relativeTime } from '@/lib/conversations'
import { ErrorText } from '@/components/ui/error-text'

/* The agent's memory by subject, and what changed lately in all of it. */

const message = (failure: unknown, fallback: string) => (failure instanceof Error ? failure.message : fallback)

/** `onUndone` lets the general notes above be read again. */
export function MemoryTopics({ agentId, onUndone }: { agentId: number; onUndone: () => void }) {
  const [topics, setTopics] = useState<MemoryTopic[]>([])
  const [history, setHistory] = useState<MemoryChange[] | null>(null)
  const [open, setOpen] = useState<{ name: string; draft: string; version: number; isNew: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Quieter than an action that failed: the general notes above still work.
  const [unavailable, setUnavailable] = useState(false)

  const load = useCallback((signal?: AbortSignal) => getMemoryTopics(agentId, signal).then(found => {
    if (Array.isArray(found)) setTopics(found)
  }), [agentId])

  useEffect(() => {
    const abort = new AbortController()
    setTopics([])
    setHistory(null)
    setOpen(null)
    setError('')
    setUnavailable(false)
    load(abort.signal).catch(() => {
      if (!abort.signal.aborted) setUnavailable(true)
    })
    return () => abort.abort()
  }, [load])

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (failure) {
      setError(message(failure, fallback))
    } finally {
      setBusy(false)
    }
  }

  const save = (name: string, content: string, version: number) =>
    run(async () => {
      setTopics(await saveMemoryTopic(agentId, name.trim(), content, version))
      setOpen(null)
      setHistory(null)
    }, 'Could not save the topic.')

  const showHistory = () => run(async () => setHistory(await getMemoryHistory(agentId)), 'Could not load the history.')

  const undo = (change: MemoryChange) =>
    run(async () => {
      await undoMemoryChange(agentId, change.id)
      await load()
      setHistory(await getMemoryHistory(agentId))
      onUndone()
    }, 'Could not undo the change.')

  return (
    <section aria-label="Memory topics" className="space-y-2 border-t border-hairline pt-3 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 font-medium">Topics</span>
        {topics.map(topic => (
          <Button key={topic.name} type="button" size="sm" variant={open?.name === topic.name ? 'secondary' : 'outline'} className="h-7 text-xs"
            onClick={() => setOpen({ name: topic.name, draft: topic.content, version: topic.version, isNew: false })}>
            {topic.name}
          </Button>
        ))}
        <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setOpen({ name: '', draft: '', version: 0, isNew: true })}>
          New topic
        </Button>
        <Button type="button" size="sm" variant="ghost" className="ml-auto h-7 text-xs" onClick={() => (history ? setHistory(null) : void showHistory())} disabled={busy}>
          {history ? 'Hide history' : 'History'}
        </Button>
      </div>

      {open && (
        <div className="space-y-2">
          {open.isNew && <Input aria-label="Topic name" placeholder="Topic name" maxLength={60} value={open.name} onChange={event => setOpen({ ...open, name: event.target.value })} className="h-8 text-xs" />}
          <Textarea aria-label="Topic notes" rows={6} value={open.draft} onChange={event => setOpen({ ...open, draft: event.target.value })} className="font-mono text-xs" />
          <div className="flex gap-2">
            <Button type="button" size="sm" onClick={() => void save(open.name, open.draft, open.version)} disabled={busy || !open.name.trim() || !open.draft.trim()}>
              Save topic
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(null)}>Close</Button>
            {!open.isNew && (
              <Button type="button" size="sm" variant="ghost" className="ml-auto text-danger" onClick={() => void save(open.name, '', open.version)} disabled={busy}>
                Delete topic
              </Button>
            )}
          </div>
        </div>
      )}

      {history && (
        <ul aria-label="Memory history" className="max-h-56 space-y-1.5 overflow-y-auto">
          {history.length === 0 && <li className="text-muted-foreground">No changes yet.</li>}
          {history.map(change => (
            <li key={change.id} className="rounded-md border border-hairline p-2">
              <div className="flex items-center gap-2">
                <span className="font-medium">{change.topic ?? 'General'}</span>
                <span className="text-muted-foreground">{change.author === 'user' ? 'You' : 'Agent'} · {relativeTime(change.created_at).toLowerCase()}</span>
                <Button type="button" size="sm" variant="ghost" className="ml-auto h-6 text-xs" onClick={() => void undo(change)} disabled={busy}>Undo</Button>
              </div>
              <details>
                <summary className="cursor-pointer text-muted-foreground">What changed</summary>
                <p className="mt-1 text-muted-foreground">Before</p>
                <pre className="whitespace-pre-wrap">{change.before || '(empty)'}</pre>
                <p className="mt-1 text-muted-foreground">After</p>
                <pre className="whitespace-pre-wrap">{change.after || '(deleted)'}</pre>
              </details>
            </li>
          ))}
        </ul>
      )}
      {unavailable && <p className="text-muted-foreground">Could not load the topics.</p>}
      {error && <ErrorText className="text-[length:inherit]">{error}</ErrorText>}
    </section>
  )
}
