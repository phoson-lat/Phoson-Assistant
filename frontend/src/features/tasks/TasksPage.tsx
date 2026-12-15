import { useEffect, useMemo, useState, type ComponentType, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { CalendarClock, ChevronRight, Hand, ListChecks, Pause, Play, Plus, RefreshCw, Trash2, Webhook } from 'lucide-react'

import { Notice, Page, PageHeader, Panel, Segmented, Stat, StatusBadge, useNotice, type Tone } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  ApiError, createTask, deleteTask as removeTask, getTask, listTasks, updateTask,
  type DelegatedTask, type DelegatedTaskCreateResult, type DelegatedTaskDetail, type DelegatedTaskStatus,
  type TaskExecution, type TaskTriggerKind,
} from '@/lib/api'
import { useConversations, relativeTime } from '@/lib/conversations'
import { cn } from '@/lib/utils'

const stateMeta: Record<DelegatedTaskStatus, { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: 'muted' },
  running: { label: 'Running', tone: 'violet' },
  completed: { label: 'Completed', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  scheduled: { label: 'Scheduled', tone: 'muted' },
  listening: { label: 'Listening', tone: 'muted' },
  paused: { label: 'Paused', tone: 'muted' },
}

const triggerIcon: Record<TaskTriggerKind, ComponentType<{ className?: string }>> = {
  manual: Hand,
  schedule: CalendarClock,
  webhook: Webhook,
}

const executionMeta: Record<TaskExecution['status'], { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: 'muted' },
  running: { label: 'Running', tone: 'violet' },
  done: { label: 'Completed', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
}

function triggerLabel(task: DelegatedTask): string {
  if (task.trigger_kind === 'schedule') return `${task.schedule_cron ?? ''} (${task.schedule_timezone ?? 'UTC'})`
  if (task.trigger_kind === 'webhook') return 'Webhook endpoint'
  return 'Manual'
}

function taskTime(task: DelegatedTask) {
  if (!task.enabled) return { last: task.last_run_at ? relativeTime(task.last_run_at) : 'Not run yet', next: 'Paused' }
  if (task.next_run_at) return { last: task.last_run_at ? `Last: ${relativeTime(task.last_run_at)}` : 'Not run yet', next: `Next: ${relativeTime(task.next_run_at)}` }
  return { last: task.last_run_at ? relativeTime(task.last_run_at) : 'Not run yet', next: '' }
}

type Filter = 'all' | 'active' | 'scheduled' | 'done'
const filterMatch: Record<Filter, (task: DelegatedTask) => boolean> = {
  all: () => true,
  active: task => task.status === 'queued' || task.status === 'running',
  scheduled: task => task.status === 'scheduled' || task.status === 'listening' || task.status === 'paused',
  done: task => task.status === 'completed' || task.status === 'failed',
}

function TaskRow({
  task,
  onOpen,
  onToggle,
  onDelete,
}: {
  task: DelegatedTask
  onOpen: (task: DelegatedTask) => void
  onToggle: (task: DelegatedTask) => Promise<void>
  onDelete: (task: DelegatedTask) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<DelegatedTaskDetail | null>(null)
  const [detailError, setDetailError] = useState('')
  const [acting, setActing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const meta = stateMeta[task.status]
  const TriggerIcon = triggerIcon[task.trigger_kind]
  const times = taskTime(task)
  const detailsId = `task-${task.id}-details`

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
  }, [open, task.id])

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

  return (
    <li className="border-b border-[var(--phoson-hairline)] last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        aria-controls={detailsId}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors dashboard-hover"
      >
        <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-[0.8125rem] font-medium">{task.title}</span>
            <StatusBadge tone={meta.tone}>{meta.label}</StatusBadge>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            <span>{task.subagent_name}</span>
            <span className="flex items-center gap-1">
              <TriggerIcon className="size-3" />
              {triggerLabel(task)}
            </span>
          </div>
        </div>
        <div className="hidden shrink-0 text-right text-xs sm:block">
          <div>{times.last}</div>
          <div className="text-muted-foreground">{times.next || '—'}</div>
        </div>
      </button>

      {open && (
        <div id={detailsId} className="phoson-step-in border-t border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] px-4 py-3 sm:pl-10">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">Executions</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {task.trigger_kind !== 'manual' && (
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
          {detailError && <p role="alert" className="mt-2 text-xs text-danger">{detailError}</p>}
          {!detail && !detailError && <p className="mt-2 text-xs text-muted-foreground">Loading executions…</p>}
          {detail && detail.executions.length === 0 && <p className="mt-2 text-xs text-muted-foreground">No executions yet.</p>}
          {detail && detail.executions.length > 0 && (
            <ol className="mt-2 space-y-1.5">
              {detail.executions.map(execution => (
                <li key={execution.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                  <StatusBadge tone={executionMeta[execution.status].tone} className="text-[0.65rem]">
                    {executionMeta[execution.status].label}
                  </StatusBadge>
                  <span className="text-muted-foreground">{relativeTime(execution.created_at)}</span>
                  <span className="min-w-0 flex-1">{execution.prompt_preview || 'Task instructions'}</span>
                  {execution.attempts > 1 && <span className="font-mono text-[0.7rem] text-muted-foreground">Attempts {execution.attempts}</span>}
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </li>
  )
}

function CreateTaskDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (task: DelegatedTaskCreateResult) => void
}) {
  const [title, setTitle] = useState('')
  const [instructions, setInstructions] = useState('')
  const [subagentName, setSubagentName] = useState('Task assistant')
  const [trigger, setTrigger] = useState<TaskTriggerKind>('manual')
  const [cron, setCron] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      const created = await createTask({
        title,
        instructions,
        subagent_name: subagentName || undefined,
        trigger_kind: trigger,
        schedule_cron: trigger === 'schedule' ? cron : null,
      })
      onCreated(created)
      setTitle('')
      setInstructions('')
      setSubagentName('Task assistant')
      setTrigger('manual')
      setCron('')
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
          <DialogDescription>Create a durable task with its own conversation and assigned subagent.</DialogDescription>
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
            <Label htmlFor="task-subagent">Subagent name</Label>
            <Input id="task-subagent" value={subagentName} onChange={event => setSubagentName(event.target.value)} maxLength={100} />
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
              <option value="schedule">Schedule (cron)</option>
              <option value="webhook">Webhook</option>
            </select>
          </div>
          {trigger === 'schedule' && (
            <div className="space-y-1.5">
              <Label htmlFor="task-cron">Cron expression</Label>
              <Input id="task-cron" value={cron} onChange={event => setCron(event.target.value)} placeholder="0 8 * * 1-5" maxLength={120} required />
              <p className="text-xs text-muted-foreground">Uses your profile timezone (UTC by default).</p>
            </div>
          )}
          {trigger === 'webhook' && (
            <p className="text-xs text-muted-foreground">A webhook URL will be generated and shown once after creation.</p>
          )}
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
  const [createOpen, setCreateOpen] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')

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

  const visible = useMemo(() => tasks.filter(filterMatch[filter]), [tasks, filter])
  const count = (predicate: (task: DelegatedTask) => boolean) => tasks.filter(predicate).length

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
        eyebrow="Work your agents do on their own"
        title="Tasks"
        subtitle="Durable manual, scheduled and webhook-triggered tasks, with every execution recorded."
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
          <p className="text-[0.8125rem] text-muted-foreground">Expand a task to see its executions; open its conversation to follow it up.</p>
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
              <TaskRow key={task.id} task={task} onOpen={openConversation} onToggle={toggleTask} onDelete={deleteTaskAction} />
            ))}
          </ul>
        ) : (
          <div className="flex min-h-40 flex-col items-center justify-center gap-1.5 text-center">
            <ListChecks className="size-5 text-muted-foreground" />
            <p className="text-sm font-medium">{tasks.length === 0 ? 'No tasks yet' : 'No tasks here'}</p>
            {tasks.length === 0 && <p className="text-xs text-muted-foreground">Create a task to start your agent on real work.</p>}
          </div>
        ))}
      </Panel>

      <p className="mt-4 text-center text-xs text-muted-foreground">Tasks run with your configured agent model and use their assigned subagent instructions.</p>

      <CreateTaskDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={onCreated} />
    </Page>
  )
}
