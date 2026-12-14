import { useMemo, useState, type ComponentType } from 'react'
import { CalendarClock, ChevronRight, Hand, ListChecks, MessageSquare, Pause, Play, Plus, RotateCcw, Square, Webhook } from 'lucide-react'

import { Notice, Page, PageHeader, Panel, PreviewFootnote, Segmented, Stat, StatusBadge, useNotice, type Tone } from '@/components/page'
import { Button } from '@/components/ui/button'
import { agentName, tasks as sampleTasks, type Execution, type Task, type TaskState, type Trigger } from '@/lib/sample-data'
import { cn } from '@/lib/utils'

const stateMeta: Record<TaskState, { label: string; tone: Tone }> = {
  Executing: { label: 'Running', tone: 'violet' },
  WaitingApproval: { label: 'Needs approval', tone: 'warning' },
  Scheduled: { label: 'Scheduled', tone: 'muted' },
  Completed: { label: 'Completed', tone: 'success' },
  Failed: { label: 'Failed', tone: 'danger' },
  Paused: { label: 'Paused', tone: 'muted' },
}

const triggerIcon: Record<Trigger['kind'], ComponentType<{ className?: string }>> = {
  schedule: CalendarClock,
  webhook: Webhook,
  channel: MessageSquare,
  manual: Hand,
}

const executionTone: Record<Execution['status'], Tone> = { Completed: 'success', Failed: 'danger', Running: 'violet', Cancelled: 'muted' }

type Filter = 'all' | 'active' | 'scheduled' | 'done'
const filterMatch: Record<Filter, (task: Task) => boolean> = {
  all: () => true,
  active: task => task.state === 'Executing' || task.state === 'WaitingApproval',
  scheduled: task => task.state === 'Scheduled' || task.state === 'Paused',
  done: task => task.state === 'Completed' || task.state === 'Failed',
}

function TaskRow({ task, onAction }: { task: Task; onAction: (task: Task, action: 'pause' | 'resume' | 'cancel' | 'retry' | 'approve') => void }) {
  const [open, setOpen] = useState(false)
  const meta = stateMeta[task.state]
  const TriggerIcon = triggerIcon[task.trigger.kind]
  const detailsId = `task-${task.id}-details`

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
            <span>{agentName(task.agentId)}</span>
            <span className="flex items-center gap-1">
              <TriggerIcon className="size-3" />
              {task.trigger.label}
            </span>
          </div>
        </div>
        <div className="hidden shrink-0 text-right text-xs sm:block">
          <div>{task.lastRun}</div>
          <div className="text-muted-foreground">{task.nextRun ? `Next: ${task.nextRun}` : '—'}</div>
        </div>
      </button>

      {open && (
        <div id={detailsId} className="phoson-step-in border-t border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] px-4 py-3 sm:pl-10">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">Executions</p>
            <div className="flex flex-wrap gap-1.5">
              {task.state === 'WaitingApproval' && (
                <Button size="sm" className="h-7 text-xs" onClick={() => onAction(task, 'approve')}>
                  Review approval
                </Button>
              )}
              {task.state === 'Failed' && (
                <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onAction(task, 'retry')}>
                  <RotateCcw />
                  Retry
                </Button>
              )}
              {task.state === 'Paused' ? (
                <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => onAction(task, 'resume')}>
                  <Play />
                  Resume
                </Button>
              ) : (
                task.state !== 'Completed' && (
                  <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => onAction(task, 'pause')}>
                    <Pause />
                    Pause
                  </Button>
                )
              )}
              {(task.state === 'Executing' || task.state === 'WaitingApproval') && (
                <Button variant="ghost" size="sm" className="h-7 text-xs text-danger hover:text-danger" onClick={() => onAction(task, 'cancel')}>
                  <Square />
                  Cancel
                </Button>
              )}
            </div>
          </div>
          <ol className="mt-2 space-y-1.5">
            {task.executions.map(execution => (
              <li key={execution.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
                <StatusBadge tone={executionTone[execution.status]} className="text-[0.65rem]">
                  {execution.status}
                </StatusBadge>
                <span className="text-muted-foreground">{execution.started}</span>
                <span className="min-w-0 flex-1">{execution.note}</span>
                <span className="font-mono text-[0.7rem] text-muted-foreground">{execution.duration}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </li>
  )
}

export default function TasksPage() {
  const { notice, setNotice, clear } = useNotice()
  const [filter, setFilter] = useState<Filter>('all')
  const visible = useMemo(() => sampleTasks.filter(filterMatch[filter]), [filter])
  const count = (state: TaskState) => sampleTasks.filter(task => task.state === state).length

  const onAction = (task: Task, action: string) => {
    if (action === 'approve') return setNotice(`"${task.title}" is waiting for approval. Approvals are reviewed from Chat or a linked channel.`)
    setNotice(`${action[0].toUpperCase()}${action.slice(1)} is a preview action; "${task.title}" was not changed.`)
  }

  return (
    <Page labelledBy="page-title">
      <PageHeader
        eyebrow="Work your agents do on their own"
        title="Tasks"
        subtitle="Scheduled, event-driven and conversation tasks, with every execution recorded."
        action={
          <Button onClick={() => setNotice('Task creation is a preview and is not connected to a backend.')}>
            <Plus />
            New task
          </Button>
        }
      />

      <div className="mt-8 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Running" value={count('Executing')} tone="violet" />
        <Stat label="Needs approval" value={count('WaitingApproval')} tone="warning" />
        <Stat label="Scheduled" value={count('Scheduled')} tone="muted" />
        <Stat label="Failed" value={count('Failed')} tone="danger" />
      </div>

      <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-base font-medium">All tasks</h2>
          <p className="text-[0.8125rem] text-muted-foreground">Expand a task to see its executions and actions.</p>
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
        {visible.length > 0 ? (
          <ul className="phoson-stagger">
            {visible.map(task => (
              <TaskRow key={task.id} task={task} onAction={onAction} />
            ))}
          </ul>
        ) : (
          <div className="flex min-h-40 flex-col items-center justify-center gap-1.5 text-center">
            <ListChecks className="size-5 text-muted-foreground" />
            <p className="text-sm font-medium">No tasks here</p>
          </div>
        )}
      </Panel>

      <PreviewFootnote>Showing sample tasks · Pausing, cancelling and retrying are not saved in this preview.</PreviewFootnote>
    </Page>
  )
}
