import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Ban, Bot, Check, Clock, Loader2, Send, ShieldAlert, Square, X } from 'lucide-react'

import { ThinkingIndicator } from '@/components/thinking-indicator'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, cancelWorkerTask, type DelegatedTaskStatus, type TaskExecution } from '@/lib/api'
import { relativeTime } from '@/lib/conversations'
import { describeFailure, followTask } from '@/lib/task-stream'
import { cn } from '@/lib/utils'
import { applyPartEvent, type ReplyPart } from '@/features/chat/reply-parts'
import { formatDurationMs } from '@/features/chat/tool-labels'
import { ReplyParts } from '@/features/chat/tool-ui'

/*
 * Agent-facing pieces of the Tasks screen: an avatar that shows whether the agent is
 * working, a run timeline, and the live trace of the run in progress.
 */

const isWorking = (status: DelegatedTaskStatus) => status === 'running' || status === 'queued' || status === 'waiting'

/** The task's agent: a tile that pulses while it works and tints when it failed. */
export function AgentAvatar({ status, enabled }: { status: DelegatedTaskStatus; enabled: boolean }) {
  const working = isWorking(status)
  return (
    <div className="relative grid size-9 shrink-0 place-items-center" aria-hidden="true">
      {status === 'running' && <span className="absolute inset-0 rounded-lg bg-violet/25 motion-safe:animate-ping" />}
      <div
        className={cn(
          'relative grid size-9 place-items-center rounded-lg border transition-colors',
          working
            ? 'border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)] text-violet-soft'
            : status === 'failed'
              ? 'border-danger/40 bg-danger/10 text-danger'
              : 'border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] text-muted-foreground',
          !enabled && 'opacity-60',
        )}
      >
        <Bot className="size-4" />
      </div>
      <span
        className={cn(
          'absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-[var(--phoson-surface)]',
          status === 'running' ? 'bg-violet' : status === 'failed' ? 'bg-danger' : status === 'completed' ? 'bg-success' : 'bg-muted-foreground',
        )}
      />
    </div>
  )
}

const agents = (count: number) => `${count} ${count === 1 ? 'agent' : 'agents'}`

function pulseLabel(running: number, queued: number) {
  if (running > 0) return `${agents(running)} working${queued > 0 ? ` · ${queued} queued` : ''}`
  if (queued > 0) return `${agents(queued)} queued`
  return 'All agents idle'
}

/** One-line live summary for the page header: how many agents are working right now. */
export function AgentPulse({ running, queued }: { running: number; queued: number }) {
  const busy = running + queued > 0
  return (
    <span
      className={cn(
        'inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs',
        busy ? 'border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)]' : 'border-[var(--phoson-hairline)] text-muted-foreground',
      )}
    >
      <span className="relative flex size-2">
        {busy && <span className="absolute inline-flex size-full rounded-full bg-violet opacity-60 motion-safe:animate-ping" />}
        <span className={cn('relative inline-flex size-2 rounded-full', busy ? 'bg-violet' : 'bg-muted-foreground')} />
      </span>
      {pulseLabel(running, queued)}
    </span>
  )
}

const runIcon = {
  queued: { icon: Clock, ring: 'border-[var(--phoson-hairline)] text-muted-foreground', label: 'Queued' },
  running: { icon: Loader2, ring: 'border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)] text-violet-soft', label: 'Running' },
  cancelling: { icon: Loader2, ring: 'border-[var(--phoson-hairline)] text-muted-foreground', label: 'Stopping…' },
  waiting: { icon: ShieldAlert, ring: 'border-warning/40 text-warning', label: 'Needs your approval' },
  done: { icon: Check, ring: 'border-success/40 text-success', label: 'Completed' },
  failed: { icon: X, ring: 'border-danger/40 text-danger', label: 'Failed' },
  cancelled: { icon: Ban, ring: 'border-[var(--phoson-hairline)] text-muted-foreground', label: 'Stopped' },
} as const

function runDuration(execution: TaskExecution) {
  if (!execution.finished_at) return null
  const ms = new Date(execution.finished_at).getTime() - new Date(execution.created_at).getTime()
  return Number.isFinite(ms) && ms >= 0 ? formatDurationMs(ms) : null
}

/**
 * Streams a run's stored events and renders the agent's tool calls and text. The server
 * replays every event from the start and holds the stream open until the run ends, so the
 * same view follows a queued or running run live and replays a finished one.
 */
/** What a run left behind: the agent's activity and, if it failed, why. */
type Trace = { parts: ReplyPart[]; failure?: string; stopped?: boolean }

const STOPPED_NOTE = 'You stopped this run. Anything it did before stopping is kept.'

function RunTrace({ executionId, live, waiting, onSettled }: {
  executionId: number
  live: boolean
  waiting?: boolean
  onSettled: (trace: Trace) => void
}) {
  const [parts, setParts] = useState<ReplyPart[]>([])
  const [error, setError] = useState('')
  const settled = useRef(onSettled)
  settled.current = onSettled
  // The stream can end in the same tick as its last event, before a render; keep the
  // parts in a ref too so the settled trace includes everything.
  const latest = useRef<ReplyPart[]>([])

  useEffect(() => {
    const abort = new AbortController()
    latest.current = []
    setParts([])
    setError('')
    followTask(
      executionId,
      event => {
        // A retry starts the reply over; drop what the failed attempt produced.
        latest.current = event.type === 'attempt.started' && event.attempt > 1 ? [] : applyPartEvent(latest.current, event)
        setParts(latest.current)
      },
      abort.signal,
    )
      .then(outcome => {
        settled.current({
          parts: latest.current,
          failure: outcome.status === 'failed' ? describeFailure(outcome.reason, outcome.detail) : undefined,
          stopped: outcome.status === 'cancelled',
        })
      })
      .catch(failure => {
        if (abort.signal.aborted) return
        setError(failure instanceof Error ? failure.message : 'Could not load the activity of this run.')
      })
    return () => abort.abort()
  }, [executionId])

  return (
    <TracePanel label={live ? 'Live agent activity' : 'Agent activity'} live={live}>
      {parts.length === 0 && !error && (live
        ? <ThinkingIndicator label={waiting ? 'Waiting for the agent' : 'Agent is working'} className="text-xs" />
        : <p className="text-xs text-muted-foreground">Loading activity…</p>)}
      {parts.length > 0 && <ReplyParts parts={parts} streaming={live} />}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </TracePanel>
  )
}

function TraceView({ trace }: { trace: Trace }) {
  return (
    <TracePanel label="Agent activity">
      {trace.parts.length > 0 && <ReplyParts parts={trace.parts} />}
      {trace.failure && <p role="alert" className={cn('text-xs text-danger', trace.parts.length > 0 && 'mt-2')}>{trace.failure}</p>}
      {trace.stopped && <p className={cn('text-xs text-muted-foreground', trace.parts.length > 0 && 'mt-2')}>{STOPPED_NOTE}</p>}
      {trace.parts.length === 0 && !trace.failure && !trace.stopped && <p className="text-xs text-muted-foreground">No recorded activity.</p>}
    </TracePanel>
  )
}

function TracePanel({ label, live, children }: { label: string; live?: boolean; children: ReactNode }) {
  return (
    <div
      aria-label={label}
      className={cn(
        'mt-2 rounded-lg border bg-[var(--phoson-surface)] px-3 py-2 text-[0.8125rem]',
        live ? 'border-[var(--dashboard-accent-border)]' : 'border-[var(--phoson-hairline)]',
      )}
    >
      {children}
    </div>
  )
}

/**
 * Every run of the task, newest first, on a vertical timeline. Active runs stream live;
 * a finished run shows its trace on demand, and one watched to its end keeps it in view.
 */
export function RunTimeline({ executions, onRunSettled }: { executions: TaskExecution[]; onRunSettled: () => void }) {
  const [traces, setTraces] = useState<Record<number, Trace>>({})
  const [shown, setShown] = useState<Set<number>>(() => new Set())
  const [stopping, setStopping] = useState<Set<number>>(() => new Set())
  const [stopError, setStopError] = useState('')
  const total = executions.length

  async function stop(id: number) {
    setStopError('')
    setStopping(current => new Set(current).add(id))
    try {
      // The live trace then ends with the cancellation and the list refreshes.
      await cancelWorkerTask(id)
    } catch (error) {
      setStopping(current => {
        const next = new Set(current)
        next.delete(id)
        return next
      })
      // 409: it finished on its own meanwhile.
      if (!(error instanceof ApiError && error.status === 409)) setStopError(error instanceof Error ? error.message : 'Could not stop the run.')
    }
  }

  const keep = (id: number, trace: Trace) => setTraces(current => ({ ...current, [id]: trace }))
  const toggle = (id: number) =>
    setShown(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  return (
    <ol
      aria-label="Run timeline"
      className={cn(
        'relative mt-3 space-y-3',
        // The spine only connects runs; a single run stands alone.
        total > 1 && 'before:absolute before:top-3 before:bottom-3 before:left-[0.6875rem] before:w-px before:bg-[var(--phoson-hairline)]',
      )}
    >
      {executions.map((execution, i) => {
        const meta = runIcon[execution.status]
        const Icon = meta.icon
        const duration = runDuration(execution)
        const active = execution.status === 'queued' || execution.status === 'running' || execution.status === 'waiting'
        const trace = traces[execution.id]
        return (
          <li key={execution.id} className="relative flex gap-3">
            <span className={cn('relative z-10 grid size-6 shrink-0 place-items-center rounded-full border bg-[var(--phoson-surface)]', meta.ring)}>
              <Icon className={cn('size-3', (execution.status === 'running' || execution.status === 'cancelling') && 'motion-safe:animate-spin')} />
            </span>
            <div className="min-w-0 flex-1 pt-0.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                <span className="font-medium">Run #{total - i}</span>
                <span className="text-muted-foreground">{meta.label}</span>
                <span className="text-muted-foreground">· {relativeTime(execution.created_at)}</span>
                {duration && <span className="font-mono text-[0.7rem] text-muted-foreground">· {duration}</span>}
                {execution.attempts > 1 && <span className="font-mono text-[0.7rem] text-warning">· Attempts {execution.attempts}</span>}
                {active && (
                  <button
                    type="button"
                    onClick={() => void stop(execution.id)}
                    disabled={stopping.has(execution.id)}
                    className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[0.7rem] text-muted-foreground dashboard-hover hover:text-danger disabled:opacity-50"
                  >
                    <Square className="size-2.5 fill-current" />
                    {stopping.has(execution.id) ? 'Stopping…' : 'Stop run'}
                  </button>
                )}
                {!active && (
                  <button
                    type="button"
                    onClick={() => toggle(execution.id)}
                    aria-expanded={shown.has(execution.id)}
                    className="ml-auto rounded px-1.5 py-0.5 text-[0.7rem] text-muted-foreground dashboard-hover hover:text-foreground"
                  >
                    {shown.has(execution.id) ? 'Hide trace' : 'Show trace'}
                  </button>
                )}
              </div>
              <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{execution.prompt_preview || 'Task instructions'}</p>
              {active && (
                <RunTrace
                  executionId={execution.id}
                  live
                  waiting={execution.status === 'queued'}
                  onSettled={settledTrace => {
                    keep(execution.id, settledTrace)
                    setShown(current => new Set(current).add(execution.id))
                    onRunSettled()
                  }}
                />
              )}
              {!active && shown.has(execution.id) && (trace
                ? <TraceView trace={trace} />
                : <RunTrace executionId={execution.id} live={false} onSettled={settledTrace => keep(execution.id, settledTrace)} />)}
            </div>
          </li>
        )
      })}
      {stopError && <li role="alert" className="text-xs text-danger">{stopError}</li>}
    </ol>
  )
}

/** Sends the agent a follow-up instruction; it runs after the current turn in the task conversation. */
export function InstructAgent({ agentName, onSend }: { agentName: string; onSend: (content: string) => Promise<void> }) {
  const [value, setValue] = useState('')
  const [sending, setSending] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const content = value.trim()
    if (!content) return
    setSending(true)
    try {
      await onSend(content)
      setValue('')
    } finally {
      setSending(false)
    }
  }

  return (
    <form onSubmit={event => void submit(event)} className="mt-4 flex items-center gap-2">
      <Input
        value={value}
        onChange={event => setValue(event.target.value)}
        placeholder={`Tell ${agentName} what to do next…`}
        aria-label="Instruction for the agent"
        maxLength={100_000}
        className="h-8 text-xs"
        disabled={sending}
      />
      <Button type="submit" size="sm" className="h-8 text-xs" disabled={sending || !value.trim()}>
        <Send />
        {sending ? 'Sending…' : 'Send'}
      </Button>
    </form>
  )
}
