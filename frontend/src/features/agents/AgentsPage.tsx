import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { ArrowRight, BookOpen, ChartColumn, Cpu, Crown, Flag, Pencil, Plus, RefreshCw, Trash2, Users } from 'lucide-react'

import { shimmerTextStyle } from '@/components/thinking-indicator'
import { Notice, Page, PageHeader, Panel, StatusBadge, useNotice } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  ApiError, createAgent, deleteAgent, getAgentMemory, getUsage, listAgents, listProviderConnections, listProviderModels, saveAgentMemory, updateAgent,
  type Agent, type AgentInput, type AgentMemory, type AgentUsage, type ProviderConnection, type ProviderModel,
} from '@/lib/api'
import { MemoryTopics } from './MemoryTopics'
import { relativeTime } from '@/lib/conversations'
import { costLabel, formatTokens } from '@/lib/usage'
import { cn } from '@/lib/utils'
import { AgentAvatar, AgentPulse } from '@/features/tasks/task-ui'

const POLL_MS = 4000

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/** What the agent is doing right now, in a few words. */
function activityLabel(agent: Agent) {
  if (agent.running_count > 0) return `Working on ${plural(agent.running_count, 'run')}`
  if (agent.queued_count > 0) return `${plural(agent.queued_count, 'run')} queued`
  return 'Idle'
}

/** Model ids are often "vendor/model"; the last part reads best. */
const shortModel = (id: string) => id.split('/').pop() ?? id

const avatarStatus = (agent: Agent) => (agent.running_count > 0 ? 'running' : agent.queued_count > 0 ? 'queued' : 'paused')

function AgentCard({
  agent,
  spend,
  onEdit,
  onMemory,
  onDelete,
}: {
  agent: Agent
  /** What the agent's model calls used in the last 30 days, once loaded. */
  spend?: AgentUsage | null
  onEdit: (agent: Agent) => void
  onMemory: (agent: Agent) => void
  onDelete: (agent: Agent) => Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const working = agent.running_count > 0
  const ownsTasks = agent.task_count > 0

  async function confirmDelete() {
    setDeleting(true)
    try {
      await onDelete(agent)
    } finally {
      setDeleting(false)
      setConfirming(false)
    }
  }

  return (
    <li
      aria-label={agent.name}
      className={cn(
        'relative flex flex-col overflow-hidden rounded-[var(--radius)] border bg-[var(--phoson-surface)] p-4 transition-colors',
        agent.is_primary ? 'border-[var(--dashboard-accent-border)] md:col-span-2' : 'border-[var(--phoson-hairline)]',
        working && 'before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-violet',
      )}
    >
      <div className="flex items-start gap-3">
        <AgentAvatar status={avatarStatus(agent)} enabled />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-sm font-medium">{agent.name}</h3>
            {agent.is_primary && (
              <StatusBadge tone="violet" className="gap-1">
                <Crown className="size-3" />
                Primary
              </StatusBadge>
            )}
          </div>
          <p className="mt-0.5 text-[0.8125rem] text-muted-foreground">{agent.role || 'No role yet'}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button variant="ghost" size="icon" className="size-8" onClick={() => onMemory(agent)} aria-label={`Memory of ${agent.name}`} title="Memory">
            <BookOpen />
          </Button>
          <Button variant="ghost" size="icon" className="size-8" onClick={() => onEdit(agent)} aria-label={`Edit ${agent.name}`} title="Edit">
            <Pencil />
          </Button>
          {!agent.is_primary && (
            <Button
              variant="ghost"
              size="icon"
              className="size-8 text-muted-foreground hover:text-danger"
              onClick={() => setConfirming(true)}
              disabled={ownsTasks || deleting}
              aria-label={`Delete ${agent.name}`}
              title={ownsTasks ? 'Delete or finish its tasks first' : 'Delete'}
            >
              <Trash2 />
            </Button>
          )}
        </div>
      </div>

      {agent.is_primary && (
        <p className="mt-3 text-xs text-muted-foreground">
          Talks with you in chat and delegates missions to the rest of your agents.
        </p>
      )}

      {agent.goals && (
        <div className="mt-3 flex gap-2 rounded-md border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] px-3 py-2 text-xs">
          <Flag className="mt-0.5 size-3 shrink-0 text-violet-soft" />
          <p className="line-clamp-2 text-foreground/80">{agent.goals}</p>
        </div>
      )}

      <p className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground" title={agent.model ?? undefined}>
        <Cpu className="size-3 shrink-0" />
        {agent.model ? (
          <span className="truncate">
            <span className="text-foreground/80">{shortModel(agent.model)}</span> · {agent.provider_connection_name}
          </span>
        ) : (
          'Default model'
        )}
      </p>

      {spend !== undefined && (
        <Link
          to="?settings=usage"
          className="mt-1.5 flex w-fit items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
          title="Usage in the last 30 days"
        >
          <ChartColumn className="size-3 shrink-0" />
          {spend ? (
            <span className="tabular-nums">
              <span className="text-foreground/80">{costLabel(spend)}</span> · {formatTokens(spend.tokens)} tokens in 30 days
            </span>
          ) : (
            'No usage in 30 days'
          )}
        </Link>
      )}

      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-4 text-xs">
        <span className={cn(working ? 'font-medium text-violet-soft' : 'text-muted-foreground')} style={working ? shimmerTextStyle : undefined}>
          {activityLabel(agent)}
        </span>
        <Link
          to={`/tasks?agent=${agent.id}`}
          className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-muted-foreground transition-colors hover:text-foreground"
        >
          {plural(agent.task_count, 'task')}
          <ArrowRight className="size-3" />
        </Link>
      </div>

      {confirming && (
        <div role="alertdialog" aria-label={`Delete ${agent.name}?`} className="mt-3 flex items-center justify-between gap-2 rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs">
          <span>Delete {agent.name}? This cannot be undone.</span>
          <div className="flex gap-1.5">
            <Button size="sm" variant="outline" onClick={() => setConfirming(false)} disabled={deleting}>Cancel</Button>
            <Button size="sm" variant="destructive" onClick={() => void confirmDelete()} disabled={deleting}>
              {deleting ? 'Deleting…' : 'Delete'}
            </Button>
          </div>
        </div>
      )}
    </li>
  )
}

/** The agent's Markdown memory: what it keeps across runs, editable by the user. */
function MemoryDialog({ agent, onOpenChange, onSaved }: { agent?: Agent; onOpenChange: (open: boolean) => void; onSaved: (agent: Agent) => void }) {
  const [memory, setMemory] = useState<AgentMemory | null>(null)
  const [draft, setDraft] = useState('')
  const [state, setState] = useState<'loading' | 'ready' | 'saving' | 'error'>('loading')
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (!agent) return
    const abort = new AbortController()
    // Never leave another agent's notes on screen: saving them would overwrite this one's.
    setMemory(null)
    setDraft('')
    setState('loading')
    setError('')
    setStale(false)
    getAgentMemory(agent.id, abort.signal)
      .then(loaded => {
        if (abort.signal.aborted) return
        setMemory(loaded)
        setDraft(loaded.content)
        setState('ready')
      })
      .catch(failure => {
        if (abort.signal.aborted) return
        setError(failure instanceof Error ? failure.message : 'Could not load the memory.')
        setState('error')
      })
    return () => abort.abort()
  }, [agent, reloadKey])

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!agent || !memory) return
    setState('saving')
    setError('')
    try {
      const saved = await saveAgentMemory(agent.id, draft, memory.version)
      setMemory(saved)
      setDraft(saved.content)
      onSaved(agent)
      onOpenChange(false)
    } catch (failure) {
      setStale(failure instanceof ApiError && failure.status === 409)
      setError(failure instanceof Error ? failure.message : 'Could not save the memory.')
      setState('ready')
    }
  }

  const limit = memory?.limit ?? 0
  const over = limit > 0 && draft.trim().length > limit

  return (
    <Dialog open={agent !== undefined} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{agent ? `${agent.name}'s memory` : 'Memory'}</DialogTitle>
          <DialogDescription>
            Markdown notes the agent reads in every conversation and updates as it learns. Edit them to correct or remove what it remembers.
          </DialogDescription>
        </DialogHeader>
        {state === 'loading' && (
          <div className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
            <RefreshCw className="size-4 animate-spin" />
            Loading memory…
          </div>
        )}
        {state === 'error' && !memory && <p role="alert" className="text-sm text-danger">{error}</p>}
        {memory && state !== 'loading' && (
          <form onSubmit={event => void save(event)} className="space-y-2">
            <Label htmlFor="agent-memory" className="sr-only">Memory</Label>
            <Textarea
              id="agent-memory"
              value={draft}
              onChange={event => setDraft(event.target.value)}
              rows={14}
              className="min-h-64 font-mono text-xs leading-relaxed"
              placeholder="Nothing yet. The agent adds notes here as it works, or write some yourself."
            />
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>{memory.updated_at ? `Updated ${relativeTime(memory.updated_at).toLowerCase()}` : 'Never updated'}</span>
              <span className={cn(over && 'text-danger')}>{draft.trim().length.toLocaleString()} / {limit.toLocaleString()}</span>
            </div>
            {error && (
              <div role="alert" className="flex items-center justify-between gap-2 text-xs text-danger">
                <span>{error}</span>
                {stale && (
                  <Button type="button" size="sm" variant="outline" onClick={() => setReloadKey(key => key + 1)}>
                    Reload
                  </Button>
                )}
              </div>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={state === 'saving'}>
                Cancel
              </Button>
              <Button type="submit" disabled={state === 'saving' || over || draft === memory.content}>
                {state === 'saving' ? 'Saving…' : 'Save memory'}
              </Button>
            </DialogFooter>
          </form>
        )}
        {agent && memory && <MemoryTopics agentId={agent.id} onUndone={() => setReloadKey(key => key + 1)} />}
      </DialogContent>
    </Dialog>
  )
}

type Profile = Pick<AgentInput, 'name' | 'role' | 'instructions' | 'goals'>

const emptyForm: Profile = { name: '', role: '', instructions: '', goals: '' }

const selectClass =
  'border-input dark:bg-input/30 h-9 w-full rounded-md border bg-transparent px-3 py-1 text-sm shadow-xs outline-none focus-visible:ring-[3px]'

type ModelList = { status: 'idle' | 'loading' | 'ready' | 'error'; models: ProviderModel[] }

/** Provider and model for one agent: the default model, or a model from one of the user's providers. */
function ModelField({
  connectionId,
  model,
  onConnection,
  onModel,
}: {
  connectionId: string
  model: string
  onConnection: (value: string) => void
  onModel: (value: string) => void
}) {
  const [connections, setConnections] = useState<ProviderConnection[]>([])
  const [list, setList] = useState<ModelList>({ status: 'idle', models: [] })

  useEffect(() => {
    listProviderConnections().then(setConnections).catch(() => {})
  }, [])

  useEffect(() => {
    if (!connectionId) {
      setList({ status: 'idle', models: [] })
      return
    }
    const abort = new AbortController()
    setList({ status: 'loading', models: [] })
    listProviderModels(Number(connectionId), abort.signal)
      .then(models => setList({ status: 'ready', models }))
      // Some providers cannot list models; the id can still be typed.
      .catch(() => !abort.signal.aborted && setList({ status: 'error', models: [] }))
    return () => abort.abort()
  }, [connectionId])

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor="agent-provider">Provider</Label>
        <select id="agent-provider" value={connectionId} onChange={event => onConnection(event.target.value)} className={selectClass}>
          <option value="">Default model</option>
          {connections.map(connection => (
            <option key={connection.id} value={String(connection.id)}>{connection.name}</option>
          ))}
        </select>
      </div>
      {connectionId && (
        <div className="space-y-1.5">
          <Label htmlFor="agent-model">Model</Label>
          {/* Providers like OpenRouter list hundreds of models: type to filter the suggestions. */}
          <Input
            id="agent-model"
            value={model}
            onChange={event => onModel(event.target.value)}
            list="agent-model-options"
            maxLength={200}
            autoComplete="off"
            placeholder={list.status === 'loading' ? 'Loading models…' : list.status === 'ready' ? 'Search or type a model id' : 'Model id'}
          />
          {list.status === 'ready' && model.trim() && !list.models.some(item => item.id === model.trim()) && (
            <p className="text-xs text-warning">Not in this provider's model list; check the id before saving.</p>
          )}
          <datalist id="agent-model-options">
            {list.models.map(item => (
              <option key={item.id} value={item.id}>{item.name}</option>
            ))}
          </datalist>
        </div>
      )}
    </div>
  )
}

function AgentDialog({
  open,
  agent,
  onOpenChange,
  onSaved,
}: {
  open: boolean
  /** The agent being edited, or undefined to create one. */
  agent?: Agent
  onOpenChange: (open: boolean) => void
  onSaved: (agent: Agent, created: boolean) => void
}) {
  const [form, setForm] = useState<Profile>(emptyForm)
  const [connectionId, setConnectionId] = useState('')
  const [model, setModel] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    setForm(agent ? { name: agent.name, role: agent.role, instructions: agent.instructions, goals: agent.goals } : emptyForm)
    setConnectionId(agent?.provider_connection_id ? String(agent.provider_connection_id) : '')
    setModel(agent?.model ?? '')
    setError('')
  }, [open, agent])

  const field = (key: keyof Profile) => ({
    value: form[key],
    onChange: (event: { target: { value: string } }) => setForm(current => ({ ...current, [key]: event.target.value })),
  })

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (connectionId && !model.trim()) {
      setError('Choose a model for this provider.')
      return
    }
    // The primary agent always uses the default model, so its form has no model to send.
    const payload: AgentInput = agent?.is_primary
      ? form
      : { ...form, provider_connection_id: connectionId ? Number(connectionId) : null, model: connectionId ? model.trim() : null }
    setSaving(true)
    setError('')
    try {
      const saved = agent ? await updateAgent(agent.id, payload) : await createAgent(payload)
      onSaved(saved, !agent)
      onOpenChange(false)
    } catch (failure) {
      if (failure instanceof ApiError && Object.keys(failure.fields).length > 0) {
        setError(Object.values(failure.fields).join(' '))
      } else {
        setError(failure instanceof Error ? failure.message : 'Could not save the agent.')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{agent ? `Edit ${agent.name}` : 'New agent'}</DialogTitle>
          <DialogDescription>
            {agent?.is_primary
              ? 'Your primary agent is the one you chat with. Its profile applies to every conversation.'
              : 'A persistent agent with its own role. Give it tasks, or let your primary agent delegate to it.'}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={event => void submit(event)} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="agent-name">Name</Label>
            <Input id="agent-name" {...field('name')} maxLength={100} required placeholder="PR reviewer" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-role">Role</Label>
            <Input id="agent-role" {...field('role')} maxLength={200} placeholder="Reviews pull requests in my repositories" />
            <p className="text-xs text-muted-foreground">One line. Your primary agent reads it to decide who gets each task.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-instructions">Instructions</Label>
            <Textarea id="agent-instructions" {...field('instructions')} maxLength={20000} rows={4} placeholder="How it should work, what to avoid, the tone to use…" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-goals">Goals</Label>
            <Textarea id="agent-goals" {...field('goals')} maxLength={5000} rows={2} placeholder="What it is trying to achieve over time." />
          </div>
          {agent?.is_primary ? (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Cpu className="size-3" />
              Uses your default model. Change it from the model picker in chat.
            </p>
          ) : (
            open && (
              <ModelField
                connectionId={connectionId}
                model={model}
                onConnection={value => {
                  setConnectionId(value)
                  setModel('')
                }}
                onModel={setModel}
              />
            )
          )}
          {error && <p role="alert" className="text-xs text-danger">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? 'Saving…' : agent ? 'Save changes' : 'Create agent'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default function AgentsPage() {
  const { notice, setNotice, clear } = useNotice()
  const [agents, setAgents] = useState<Agent[]>([])
  const [load, setLoad] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [dialog, setDialog] = useState<{ open: boolean; agent?: Agent }>({ open: false })
  const [memoryOf, setMemoryOf] = useState<Agent | undefined>()
  const [spend, setSpend] = useState<Map<number, AgentUsage> | null>(null)

  useEffect(() => {
    const abort = new AbortController()
    setLoad('loading')
    listAgents(abort.signal)
      .then(items => {
        setAgents(items)
        setLoad('ready')
      })
      .catch(error => {
        if (abort.signal.aborted) return
        setLoadError(error instanceof Error ? error.message : 'Could not load agents.')
        setLoad('error')
      })
    return () => abort.abort()
  }, [reloadKey])

  useEffect(() => {
    const abort = new AbortController()
    getUsage(30, abort.signal)
      .then(summary => setSpend(new Map(summary.agents.flatMap(item => (item.agent_id === null ? [] : [[item.agent_id, item] as const])))))
      .catch(() => {})
    return () => abort.abort()
  }, [reloadKey])

  const running = agents.reduce((sum, agent) => sum + agent.running_count, 0)
  const queued = agents.reduce((sum, agent) => sum + agent.queued_count, 0)

  // Keep the working state current while any agent has work in flight.
  useEffect(() => {
    if (running + queued === 0 || load !== 'ready') return
    const abort = new AbortController()
    const timer = setInterval(() => {
      listAgents(abort.signal).then(setAgents).catch(() => {})
    }, POLL_MS)
    return () => {
      clearInterval(timer)
      abort.abort()
    }
  }, [running, queued, load])

  function onSaved(saved: Agent, created: boolean) {
    setAgents(current => (created ? [...current, saved] : current.map(item => (item.id === saved.id ? saved : item))))
    setNotice(created ? `${saved.name} joined your team.` : `${saved.name} updated.`)
  }

  async function onDelete(agent: Agent) {
    try {
      await deleteAgent(agent.id)
      setAgents(current => current.filter(item => item.id !== agent.id))
      setNotice(`${agent.name} deleted.`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not delete the agent.')
    }
  }

  return (
    <Page labelledBy="page-title">
      <PageHeader
        eyebrow={<AgentPulse running={running} queued={queued} />}
        title="Agents"
        subtitle="Your team of persistent agents. Each one has a role, owns its tasks and works on its own."
        action={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" onClick={() => setReloadKey(key => key + 1)} aria-label="Refresh agents" title="Refresh agents">
              <RefreshCw />
            </Button>
            <Button onClick={() => setDialog({ open: true })}>
              <Plus />
              New agent
            </Button>
          </div>
        }
      />

      <Notice message={notice} onDismiss={clear} className="mt-6" />

      {load === 'loading' && (
        <Panel className="mt-8 flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
          <RefreshCw className="size-4 animate-spin" />
          Loading agents…
        </Panel>
      )}
      {load === 'error' && (
        <Panel className="mt-8 flex min-h-40 flex-col items-center justify-center gap-2 text-center">
          <p role="alert" className="text-sm text-danger">{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => setReloadKey(key => key + 1)}>Try again</Button>
        </Panel>
      )}
      {load === 'ready' && (
        <>
          <ul aria-label="Agents" className="phoson-stagger mt-8 grid gap-3 md:grid-cols-2">
            {agents.map(agent => (
              <AgentCard key={agent.id} agent={agent} spend={spend ? (spend.get(agent.id) ?? null) : undefined} onEdit={item => setDialog({ open: true, agent: item })} onMemory={setMemoryOf} onDelete={onDelete} />
            ))}
          </ul>
          {agents.length <= 1 && (
            <div className="mt-3 flex items-center gap-3 rounded-[var(--radius)] border border-dashed border-[var(--phoson-hairline)] px-4 py-3 text-xs text-muted-foreground">
              <Users className="size-4 shrink-0" />
              <p>Add agents with their own role, like a PR reviewer or a daily briefer, or ask your primary agent in chat to create one.</p>
            </div>
          )}
        </>
      )}

      <AgentDialog
        open={dialog.open}
        agent={dialog.agent}
        onOpenChange={open => setDialog(current => ({ ...current, open }))}
        onSaved={onSaved}
      />

      <MemoryDialog
        agent={memoryOf}
        onOpenChange={open => !open && setMemoryOf(undefined)}
        onSaved={agent => setNotice(`${agent.name}'s memory saved.`)}
      />
    </Page>
  )
}
