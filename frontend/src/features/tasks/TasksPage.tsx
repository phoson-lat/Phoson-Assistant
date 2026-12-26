import { useEffect, useMemo, useState, type ComponentType, type FormEvent } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { Activity, AlarmClock, Bot, CalendarClock, ChevronRight, GitPullRequest, Hand, ListChecks, Pause, Play, Plus, RefreshCw, SlidersHorizontal, Target, Trash2, Webhook, X } from 'lucide-react'

import { shimmerTextStyle } from '@/components/thinking-indicator'
import { Notice, Page, PageHeader, Panel, Segmented, Stat, StatusBadge, useNotice, type Tone } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  ApiError, createTask, deleteTask as removeTask, getTask, listAgents, listTasks, postTaskMessage, updateTask,
  type Agent, type DelegatedTask, type DelegatedTaskCreateResult, type DelegatedTaskDetail, type DelegatedTaskStatus,
  type GitHubFilter, type Suggestion, type TaskTriggerKind,
} from '@/lib/api'
import { useConversations, relativeTime } from '@/lib/conversations'
import { cn } from '@/lib/utils'
import { AgentAvatar, AgentPulse, InstructAgent, RunTimeline } from './task-ui'
import { DEFAULT_GITHUB_FILTER, GitHubTriggerFields, githubTriggerLabel } from './github-trigger'

const stateMeta: Record<DelegatedTaskStatus, { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: 'muted' },
  running: { label: 'Running', tone: 'violet' },
  waiting: { label: 'Needs approval', tone: 'warning' },
  completed: { label: 'Completed', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  cancelled: { label: 'Stopped', tone: 'muted' },
  scheduled: { label: 'Scheduled', tone: 'muted' },
  listening: { label: 'Listening', tone: 'muted' },
  paused: { label: 'Paused', tone: 'muted' },
}

const triggerIcon: Record<TaskTriggerKind, ComponentType<{ className?: string }>> = {
  manual: Hand,
  schedule: CalendarClock,
  once: AlarmClock,
  webhook: Webhook,
  github: GitPullRequest,
}

/** A date and time as the task's timezone sees it, e.g. "Dec 24, 09:00". */
function formatInZone(iso: string, timeZone: string | null) {
  const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }
  try {
    return new Intl.DateTimeFormat([], { ...options, timeZone: timeZone ?? 'UTC' }).format(new Date(iso))
  } catch {
    return new Intl.DateTimeFormat([], options).format(new Date(iso))
  }
}

/** How long until a future time: "in 5 min", "in 3 h", "in 2 days". */
function untilTime(iso: string, now = new Date()) {
  const minutes = Math.round((new Date(iso).getTime() - now.getTime()) / 60_000)
  if (minutes < 1) return 'any moment'
  if (minutes < 60) return `in ${minutes} min`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `in ${hours} h`
  const days = Math.round(hours / 24)
  return `in ${days} ${days === 1 ? 'day' : 'days'}`
}

function triggerLabel(task: DelegatedTask): string {
  if (task.trigger_kind === 'schedule') return `${task.schedule_cron ?? ''} (${task.schedule_timezone ?? 'UTC'})`
  if (task.trigger_kind === 'once') {
    // Once it ran, the time it fired is the one worth showing.
    const at = task.next_run_at ?? task.last_run_at
    return at ? `Once · ${formatInZone(at, task.schedule_timezone)} (${task.schedule_timezone ?? 'UTC'})` : 'Once'
  }
  if (task.trigger_kind === 'webhook') return 'Webhook endpoint'
  if (task.trigger_kind === 'github') return githubTriggerLabel(task.github_filter)
  return 'Manual'
}

function taskTime(task: DelegatedTask) {
  if (!task.enabled) return { last: task.last_run_at ? relativeTime(task.last_run_at) : 'Not run yet', next: 'Paused' }
  if (task.next_run_at) return { last: task.last_run_at ? `Last: ${relativeTime(task.last_run_at)}` : 'Not run yet', next: `Next: ${untilTime(task.next_run_at)}` }
  return { last: task.last_run_at ? relativeTime(task.last_run_at) : 'Not run yet', next: '' }
}

const POLL_MS = 4000

type Filter = 'all' | 'active' | 'scheduled' | 'done'
const filterMatch: Record<Filter, (task: DelegatedTask) => boolean> = {
  all: () => true,
  active: task => task.status === 'queued' || task.status === 'running',
  scheduled: task => task.status === 'scheduled' || task.status === 'listening' || task.status === 'paused',
  done: task => task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled',
}

function TaskRow({
  task,
  onOpen,
  onToggle,
  onDelete,
  onInstruct,
  onRunSettled,
  onUpdated,
}: {
  task: DelegatedTask
  onUpdated: (task: DelegatedTask) => void
  onOpen: (task: DelegatedTask) => void
  onToggle: (task: DelegatedTask) => Promise<void>
  onDelete: (task: DelegatedTask) => Promise<void>
  onInstruct: (task: DelegatedTask, content: string) => Promise<void>
  onRunSettled: () => void
}) {
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<DelegatedTaskDetail | null>(null)
  const [detailError, setDetailError] = useState('')
  const [detailKey, setDetailKey] = useState(0)
  const [acting, setActing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [editingFilters, setEditingFilters] = useState(false)
  const meta = stateMeta[task.status]
  const TriggerIcon = triggerIcon[task.trigger_kind]
  const times = taskTime(task)
  const detailsId = `task-${task.id}-details`
  const working = task.status === 'running' || task.status === 'queued' || task.status === 'waiting'

  // Reload the runs when the task changes state, so a new or finished run shows without a click.
  useEffect(() => {
    if (!open) return
    const abort = new AbortController()
    setDetailError('')
    getTask(task.id, abort.signal)
      .then(setDetail)
      .catch(error => {
        if (abort.signal.aborted) return
        setDetailError(error instanceof Error ? error.message : 'Could not load executions.')
      })
    return () => abort.abort()
  }, [open, task.id, task.status, task.last_run_at, detailKey])

  async function toggle() {
    setActing(true)
    try {
      await onToggle(task)
    } finally {
      setActing(false)
    }
  }

  async function remove() {
    setActing(true)
    try {
      await onDelete(task)
    } finally {
      setActing(false)
      setConfirming(false)
    }
  }

  async function instruct(content: string) {
    await onInstruct(task, content)
    setDetailKey(key => key + 1)
  }

  return (
    <li
      className={cn(
        'relative border-b border-[var(--phoson-hairline)] last:border-b-0',
        // A violet edge marks agents that are working right now.
        working && 'before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-violet',
      )}
    >
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        aria-controls={detailsId}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors dashboard-hover"
      >
        <AgentAvatar status={task.status} enabled={task.enabled} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[0.8125rem] font-medium">{task.title}</span>
            <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span className="font-medium text-foreground/80">{task.agent_name}</span>
            <span className="flex items-center gap-1">
              <TriggerIcon className="size-3" />
              {triggerLabel(task)}
            </span>
            {task.status === 'running' && (
              <span className="font-medium text-violet-soft" style={shimmerTextStyle}>
                Working…
              </span>
            )}
          </div>
        </div>
        <div className="hidden shrink-0 text-right text-xs sm:block">
          <div>{times.last}</div>
          <div className="text-muted-foreground">{times.next || '—'}</div>
        </div>
        <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
      </button>

      {open && (
        <div id={detailsId} className="phoson-step-in border-t border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] px-4 py-4 sm:pl-16">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-[0.7rem] font-medium tracking-wide text-muted-foreground uppercase">
                <Target className="size-3" />
                Mission
              </p>
              <p className="mt-1 line-clamp-3 text-xs whitespace-pre-wrap">{task.instructions}</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {/* A one-time task that already ran has nothing left to pause. */}
              {task.trigger_kind !== 'manual' && !(task.trigger_kind === 'once' && !task.next_run_at) && (
                <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => void toggle()} disabled={acting}>
                  {task.enabled ? <Pause /> : <Play />}
                  {task.enabled ? 'Pause' : 'Resume'}
                </Button>
              )}
              {confirming ? (
                <>
                  <Button variant="ghost" size="sm" className="h-7 text-xs text-danger hover:text-danger" onClick={() => void remove()} disabled={acting}>
                    Confirm delete
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setConfirming(false)} disabled={acting}>
                    Cancel
                  </Button>
                </>
              ) : (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 text-muted-foreground hover:text-danger"
                  onClick={() => setConfirming(true)}
                  disabled={acting}
                  aria-label={`Delete ${task.title}`}
                  title="Delete task"
                >
                  <Trash2 className="size-3.5" />
                </Button>
              )}
              <Button size="sm" className="h-7 text-xs" onClick={() => onOpen(task)}>
                Open conversation
              </Button>
            </div>
          </div>

          {task.trigger_kind === 'github' && task.github_filter && (
            <div className="mt-4">
              <div className="flex items-center justify-between gap-2">
                <p className="flex items-center gap-1.5 text-[0.7rem] font-medium tracking-wide text-muted-foreground uppercase">
                  <GitPullRequest className="size-3" />
                  Watching
                </p>
                {!editingFilters && (
                  <Button variant="ghost" size="sm" className="h-6 text-xs" onClick={() => setEditingFilters(true)}>
                    <SlidersHorizontal />
                    Edit filters
                  </Button>
                )}
              </div>
              {editingFilters ? (
                <GitHubFilterEditor
                  task={task}
                  onCancel={() => setEditingFilters(false)}
                  onSaved={updated => {
                    onUpdated(updated)
                    setEditingFilters(false)
                  }}
                />
              ) : (
                <p className="mt-1 font-mono text-xs">{task.github_filter.repositories.join(', ')}</p>
              )}
            </div>
          )}

          <p className="mt-4 flex items-center gap-1.5 text-[0.7rem] font-medium tracking-wide text-muted-foreground uppercase">
            <Activity className="size-3" />
            Runs
          </p>
          {detailError && <p role="alert" className="mt-2 text-xs text-danger">{detailError}</p>}
          {!detail && !detailError && <p className="mt-2 text-xs text-muted-foreground">Loading executions…</p>}
          {detail && detail.executions.length === 0 && <p className="mt-2 text-xs text-muted-foreground">No executions yet.</p>}
          {detail && detail.executions.length > 0 && (
            <RunTimeline executions={detail.executions} onRunSettled={() => {
              setDetailKey(key => key + 1)
              onRunSettled()
            }} />
          )}

          <InstructAgent agentName={task.agent_name} onSend={instruct} />
        </div>
      )}
    </li>
  )
}

function GitHubFilterEditor({ task, onCancel, onSaved }: { task: DelegatedTask; onCancel: () => void; onSaved: (task: DelegatedTask) => void }) {
  const [filter, setFilter] = useState<GitHubFilter>({ ...DEFAULT_GITHUB_FILTER, ...task.github_filter })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function save() {
    if (filter.repositories.length === 0) {
      setError('Pick at least one repository.')
      return
    }
    setSaving(true)
    setError('')
    try {
      onSaved(await updateTask(task.id, { github_filter: filter }))
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save the filters.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mt-2 space-y-3 rounded-md border border-[var(--dashboard-border)] bg-background/40 p-3">
      <GitHubTriggerFields value={filter} onChange={setFilter} />
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      <div className="flex justify-end gap-1.5">
        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button size="sm" className="h-7 text-xs" onClick={() => void save()} disabled={saving}>
          {saving ? 'Saving…' : 'Save filters'}
        </Button>
      </div>
    </div>
  )
}

/** A date in the browser's local time as a `datetime-local` input value (YYYY-MM-DDTHH:mm). */
function localInputValue(date: Date) {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function CreateTaskDialog({
  open,
  onOpenChange,
  onCreated,
  agents,
  defaultAgentId,
  suggestion,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (task: DelegatedTaskCreateResult) => void
  agents: Agent[]
  defaultAgentId: number | null
  // A suggested automation the form starts from.
  suggestion?: Suggestion
}) {
  const [title, setTitle] = useState('')
  const [instructions, setInstructions] = useState('')
  // Empty means the primary agent, which the server picks when no owner is given.
  const [agentId, setAgentId] = useState('')
  const [trigger, setTrigger] = useState<TaskTriggerKind>('manual')
  const [cron, setCron] = useState('')
  const [runAt, setRunAt] = useState('')
  const [githubFilter, setGitHubFilter] = useState<GitHubFilter>(DEFAULT_GITHUB_FILTER)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // Opening the dialog from a filtered list preselects that agent.
  useEffect(() => {
    if (open) setAgentId(defaultAgentId ? String(defaultAgentId) : '')
  }, [open, defaultAgentId])

  useEffect(() => {
    if (!suggestion) return
    setTitle(suggestion.title)
    setInstructions(suggestion.request)
    setTrigger(suggestion.cron ? 'schedule' : 'manual')
    setCron(suggestion.cron)
  }, [suggestion])

  async function submit(event: FormEvent) {
    event.preventDefault()
    // The browser's clock is close enough to catch an obvious mistake; the server has the final say.
    if (trigger === 'once') {
      const when = new Date(runAt).getTime()
      if (Number.isNaN(when)) {
        setError('Pick a date and time.')
        return
      }
      if (when <= Date.now()) {
        setError('Pick a time in the future.')
        return
      }
    }
    if (trigger === 'github' && githubFilter.repositories.length === 0) {
      setError('Pick at least one repository.')
      return
    }
    setSaving(true)
    setError('')
    try {
      const created = await createTask({
        title,
        instructions,
        agent_id: agentId ? Number(agentId) : undefined,
        trigger_kind: trigger,
        schedule_cron: trigger === 'schedule' ? cron : null,
        run_at: trigger === 'once' ? runAt : null,
        github_filter: trigger === 'github' ? githubFilter : null,
      }, suggestion?.id)
      onCreated(created)
      setTitle('')
      setInstructions('')
      setTrigger('manual')
      setCron('')
      setRunAt('')
      setGitHubFilter(DEFAULT_GITHUB_FILTER)
      onOpenChange(false)
    } catch (failure) {
      if (failure instanceof ApiError && Object.keys(failure.fields).length > 0) {
        setError(Object.values(failure.fields).join(' '))
      } else {
        setError(failure instanceof Error ? failure.message : 'Could not create the task.')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New task</DialogTitle>
          <DialogDescription>Give one of your agents a mission. It runs in its own conversation.</DialogDescription>
        </DialogHeader>
        <form onSubmit={event => void submit(event)} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="task-title">Title</Label>
            <Input id="task-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={200} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="task-instructions">Instructions</Label>
            <Textarea id="task-instructions" value={instructions} onChange={event => setInstructions(event.target.value)} maxLength={20000} rows={4} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="task-agent">Agent</Label>
            <select
              id="task-agent"
              value={agentId}
              onChange={event => setAgentId(event.target.value)}
              className="border-input dark:bg-input/30 h-9 w-full rounded-md border bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
            >
              {agents.length === 0 && <option value="">Your primary agent</option>}
              {agents.map(agent => (
                <option key={agent.id} value={agent.is_primary ? '' : String(agent.id)}>
                  {agent.name}{agent.role ? ` · ${agent.role}` : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="task-trigger">Trigger</Label>
            <select
              id="task-trigger"
              value={trigger}
              onChange={event => setTrigger(event.target.value as TaskTriggerKind)}
              className="border-input dark:bg-input/30 h-9 w-full rounded-md border bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:ring-[3px]"
            >
              <option value="manual">Manual</option>
              <option value="once">Once (date &amp; time)</option>
              <option value="schedule">Schedule (cron)</option>
              <option value="webhook">Webhook</option>
              <option value="github">GitHub pull requests</option>
            </select>
          </div>
          {trigger === 'schedule' && (
            <div className="space-y-1.5">
              <Label htmlFor="task-cron">Cron expression</Label>
              <Input id="task-cron" value={cron} onChange={event => setCron(event.target.value)} placeholder="0 8 * * 1-5" maxLength={120} required />
              <p className="text-xs text-muted-foreground">Uses your profile timezone (UTC by default).</p>
            </div>
          )}
          {trigger === 'once' && (
            <div className="space-y-1.5">
              <Label htmlFor="task-run-at">Run at</Label>
              <Input id="task-run-at" type="datetime-local" value={runAt} onChange={event => setRunAt(event.target.value)} min={localInputValue(new Date())} required />
              <p className="text-xs text-muted-foreground">Runs once at this time in your profile timezone (UTC by default).</p>
            </div>
          )}
          {trigger === 'webhook' && (
            <p className="text-xs text-muted-foreground">A webhook URL will be generated and shown once after creation.</p>
          )}
          {trigger === 'github' && <GitHubTriggerFields value={githubFilter} onChange={setGitHubFilter} />}
          {error && <p role="alert" className="text-xs text-danger">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Creating…' : 'Create task'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function TasksPage() {
  const { notice, setNotice, clear } = useNotice()
  const navigate = useNavigate()
  const { add: rememberConversation } = useConversations()
  const [tasks, setTasks] = useState<DelegatedTask[]>([])
  const [load, setLoad] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const location = useLocation()
  const [suggestion, setSuggestion] = useState<Suggestion | undefined>((location.state as { suggestion?: Suggestion } | null)?.suggestion)
  const [createOpen, setCreateOpen] = useState(suggestion !== undefined)
  // Taken once: going back to this page must not open the form again.
  useEffect(() => {
    if (location.state) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null })
  }, [location, navigate])
  const [filter, setFilter] = useState<Filter>('all')
  const [agents, setAgents] = useState<Agent[]>([])
  const [params, setParams] = useSearchParams()
  const agentFilter = Number(params.get('agent')) || null
  const filteredAgent = agentFilter ? agents.find(agent => agent.id === agentFilter) : undefined

  useEffect(() => {
    const abort = new AbortController()
    listAgents(abort.signal).then(setAgents).catch(() => {})
    return () => abort.abort()
  }, [reloadKey])

  function clearAgentFilter() {
    const next = new URLSearchParams(params)
    next.delete('agent')
    setParams(next, { replace: true })
  }

  useEffect(() => {
    const abort = new AbortController()
    setLoad('loading')
    listTasks(abort.signal)
      .then(items => {
        setTasks(items)
        setLoad('ready')
      })
      .catch(error => {
        if (abort.signal.aborted) return
        setLoadError(error instanceof Error ? error.message : 'Could not load tasks.')
        setLoad('error')
      })
    return () => abort.abort()
  }, [reloadKey])

  const active = tasks.some(task => task.status === 'running' || task.status === 'queued' || task.status === 'waiting')

  // While an agent is working, refresh the list quietly so states move on their own.
  useEffect(() => {
    if (!active || load !== 'ready') return
    const abort = new AbortController()
    const timer = setInterval(() => {
      listTasks(abort.signal).then(setTasks).catch(() => {})
    }, POLL_MS)
    return () => {
      clearInterval(timer)
      abort.abort()
    }
  }, [active, load])

  /** Reloads the list without the loading state, for updates the user did not ask for. */
  function refreshQuietly() {
    listTasks().then(setTasks).catch(() => {})
  }

  const scoped = useMemo(() => (agentFilter ? tasks.filter(task => task.agent_id === agentFilter) : tasks), [tasks, agentFilter])
  const visible = useMemo(() => scoped.filter(filterMatch[filter]), [scoped, filter])
  const count = (predicate: (task: DelegatedTask) => boolean) => scoped.filter(predicate).length

  function onCreated(task: DelegatedTaskCreateResult) {
    setTasks(current => [task, ...current.filter(item => item.id !== task.id)])
    if (task.webhook_path) {
      setNotice(`Webhook created: POST ${window.location.origin}${task.webhook_path}. This URL is shown only once.`)
    } else {
      setNotice(`Task "${task.title}" created.`)
    }
  }

  async function toggleTask(task: DelegatedTask) {
    try {
      const updated = await updateTask(task.id, { enabled: !task.enabled })
      setTasks(current => current.map(item => (item.id === updated.id ? updated : item)))
      setNotice(updated.enabled ? `Task "${updated.title}" resumed.` : `Task "${updated.title}" paused.`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not update the task.')
    }
  }

  async function deleteTaskAction(task: DelegatedTask) {
    try {
      await removeTask(task.id)
      setTasks(current => current.filter(item => item.id !== task.id))
      setNotice(`Task "${task.title}" deleted.`)
    } catch (error) {
      setNotice(error instanceof ApiError && error.status === 409
        ? 'Task has a pending execution. Wait for it to finish before deleting.'
        : error instanceof Error ? error.message : 'Could not delete the task.')
    }
  }

  async function instructAgent(task: DelegatedTask, content: string) {
    try {
      await postTaskMessage(task.id, content)
      setNotice(`Instruction sent to ${task.agent_name}.`)
      setTasks(current => current.map(item => (item.id === task.id ? { ...item, status: 'queued' } : item)))
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not send the instruction.')
      throw error
    }
  }

  function openConversation(task: DelegatedTask) {
    rememberConversation({
      id: task.conversation_id,
      title: task.title,
      createdAt: task.created_at,
      updatedAt: task.updated_at,
    })
    navigate(`/chat/${task.conversation_id}`)
  }

  return (
    <Page labelledBy="page-title">
      <PageHeader
        eyebrow={<AgentPulse running={count(task => task.status === 'running')} queued={count(task => task.status === 'queued')} />}
        title="Tasks"
        subtitle="Missions your agents run on their own: right away, at a set time, on a schedule, from a webhook or on GitHub pull requests, with every run traced."
        action={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" onClick={() => setReloadKey(key => key + 1)} aria-label="Refresh tasks" title="Refresh tasks">
              <RefreshCw />
            </Button>
            <Button onClick={() => setCreateOpen(true)}>
              <Plus />
              New task
            </Button>
          </div>
        }
      />

      <div className="mt-8 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Running" value={count(task => task.status === 'running')} tone="violet" />
        <Stat label="Queued" value={count(task => task.status === 'queued')} tone="muted" />
        <Stat label="Scheduled" value={count(task => task.status === 'scheduled' || task.status === 'listening' || task.status === 'paused')} tone="muted" />
        <Stat label="Failed" value={count(task => task.status === 'failed')} tone="danger" />
      </div>

      <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-base font-medium">All tasks</h2>
          <p className="text-[0.8125rem] text-muted-foreground">Expand a task to watch its runs live, steer its agent, or open the full conversation.</p>
        </div>
        <Segmented<Filter>
          label="Filter tasks"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'All' },
            { value: 'active', label: 'Active' },
            { value: 'scheduled', label: 'Scheduled' },
            { value: 'done', label: 'Finished' },
          ]}
        />
      </div>

      {agentFilter && (
        <div className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)] py-1 pr-1 pl-2.5 text-foreground">
            <Bot className="size-3.5 text-violet-soft" />
            Owned by {filteredAgent?.name ?? scoped[0]?.agent_name ?? 'this agent'}
            <button
              type="button"
              onClick={clearAgentFilter}
              className="grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-[var(--phoson-surface-2)] hover:text-foreground"
              aria-label="Show tasks from all agents"
            >
              <X className="size-3" />
            </button>
          </span>
        </div>
      )}

      <Notice message={notice} onDismiss={clear} className="mt-4" />

      <Panel className="mt-4 overflow-hidden">
        {load === 'loading' && (
          <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
            <RefreshCw className="size-4 animate-spin" />
            Loading tasks…
          </div>
        )}
        {load === 'error' && (
          <div className="flex min-h-40 flex-col items-center justify-center gap-2 text-center">
            <p role="alert" className="text-sm text-danger">{loadError}</p>
            <Button variant="outline" size="sm" onClick={() => setReloadKey(key => key + 1)}>Try again</Button>
          </div>
        )}
        {load === 'ready' && (visible.length > 0 ? (
          <ul className="phoson-stagger">
            {visible.map(task => (
              <TaskRow key={task.id} task={task} onOpen={openConversation} onToggle={toggleTask} onDelete={deleteTaskAction} onInstruct={instructAgent} onRunSettled={refreshQuietly} onUpdated={updated => setTasks(current => current.map(item => (item.id === updated.id ? updated : item)))} />
            ))}
          </ul>
        ) : (
          <div className="flex min-h-40 flex-col items-center justify-center gap-1.5 text-center">
            <ListChecks className="size-5 text-muted-foreground" />
            <p className="text-sm font-medium">{scoped.length === 0 ? 'No tasks yet' : 'No tasks here'}</p>
            {scoped.length === 0 && <p className="text-xs text-muted-foreground">Give an agent a mission, or ask your assistant in chat to delegate one.</p>}
          </div>
        ))}
      </Panel>

      <p className="mt-4 text-center text-xs text-muted-foreground">Each task runs as the agent that owns it, with that agent's role and instructions and your configured model.</p>

      <CreateTaskDialog open={createOpen} suggestion={suggestion} onOpenChange={open => {
        setCreateOpen(open)
        if (!open) setSuggestion(undefined)
      }} onCreated={onCreated} agents={agents} defaultAgentId={filteredAgent && !filteredAgent.is_primary ? filteredAgent.id : null} />
    </Page>
  )
}
