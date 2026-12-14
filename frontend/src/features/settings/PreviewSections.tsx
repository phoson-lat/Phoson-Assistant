import { useEffect, useState } from 'react'
import { useTheme } from 'next-themes'
import { AlertTriangle, Download, Monitor, Moon, Sun } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { Field, SectionTitle, ToggleRow } from './controls'
import { VersionIndicator } from '@/components/UpdateBanner'
import { ApiError, getAutonomy, patchAutonomy } from '@/lib/api'
import { useSession } from '@/lib/session'

/* Sections without a server API yet: they work in the page but nothing is saved. */

const LEVELS = [
  { level: 0, name: 'Reactive', body: 'Only responds to your requests.' },
  { level: 1, name: 'Observer', body: 'Watches events and sends notifications.' },
  { level: 2, name: 'Advisor', body: 'Investigates and proposes actions.' },
  { level: 3, name: 'Executor', body: 'Runs actions you have authorized.' },
  { level: 4, name: 'Autonomous', body: 'Plans and acts within your policies.' },
]

function AutonomyPreview() {
  const [level, setLevel] = useState(2)
  const [paused, setPaused] = useState(false)
  const [tokens, setTokens] = useState('2000000')
  const [cost, setCost] = useState('50')
  return (
    <div className="space-y-5">
      <SectionTitle title="Autonomy & safety" hint="Defaults for new agents. No level grants unlimited permissions." />
      <div role="radiogroup" aria-label="Default autonomy level" className="space-y-1.5">
        {LEVELS.map(item => {
          const active = item.level === level
          return (
            <button
              key={item.level}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setLevel(item.level)}
              className={cn(
                'flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors',
                active ? 'border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)]' : 'border-[var(--phoson-hairline)] dashboard-hover',
              )}
            >
              <span className={cn('grid size-6 shrink-0 place-items-center rounded-md border text-[0.7rem] tabular-nums', active ? 'border-violet bg-violet text-white' : 'border-[var(--phoson-hairline)] text-muted-foreground')}>
                {item.level}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-medium">{item.name}</span>
                <span className="block text-[0.68rem] text-muted-foreground">{item.body}</span>
              </span>
            </button>
          )
        })}
      </div>
      <div className="space-y-4 border-t border-[var(--phoson-hairline)] pt-5">
        <ToggleRow id="autonomy-approval" label="Ask before sensitive actions" hint="External email, purchases, infrastructure changes and deletions always need approval." checked disabled />
        <ToggleRow id="autonomy-pause" label="Pause all agents" hint="Emergency stop: no agent starts new work until you resume." checked={paused} onChange={setPaused} />
        {paused && (
          <p className="flex items-center gap-1.5 text-[0.68rem] text-warning" role="status">
            <AlertTriangle className="size-3.5" />
            All agents would be paused. This preview does not stop anything.
          </p>
        )}
      </div>
      <div className="grid gap-4 border-t border-[var(--phoson-hairline)] pt-5 sm:grid-cols-2">
        <Field label="Monthly token budget" htmlFor="budget-tokens">
          <Input id="budget-tokens" inputMode="numeric" value={tokens} onChange={e => setTokens(e.target.value.replace(/\D/g, ''))} className="h-9 text-xs tabular-nums md:text-xs" />
        </Field>
        <Field label="Monthly cost limit (USD)" htmlFor="budget-cost" hint="Agents pause when either limit is reached.">
          <Input id="budget-cost" inputMode="decimal" value={cost} onChange={e => setCost(e.target.value.replace(/[^\d.]/g, ''))} className="h-9 text-xs tabular-nums md:text-xs" />
        </Field>
      </div>
    </div>
  )
}

/** Signed-in users get persisted autonomy settings; the dev preview stays local-only. */
export function AutonomySection() {
  const { user } = useSession()
  return user ? <AutonomyLive /> : <AutonomyPreview />
}

function AutonomyLive() {
  const [level, setLevel] = useState(2)
  const [approval, setApproval] = useState(true)
  const [paused, setPaused] = useState(false)
  const [tokens, setTokens] = useState('')
  const [cost, setCost] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    getAutonomy()
      .then(saved => {
        if (!alive) return
        setLevel(saved.default_level)
        setApproval(saved.require_approval_sensitive)
        setPaused(saved.paused_all)
        setTokens(saved.monthly_token_budget === null ? '' : String(saved.monthly_token_budget))
        setCost(saved.monthly_cost_limit_usd === null ? '' : String(saved.monthly_cost_limit_usd))
        setLoaded(true)
      })
      .catch((caught: unknown) => {
        if (alive) setError(caught instanceof ApiError ? caught.message : 'Could not load autonomy settings.')
      })
    return () => {
      alive = false
    }
  }, [])

  const save = async () => {
    setError('')
    setMessage('')
    try {
      await patchAutonomy({
        default_level: level,
        require_approval_sensitive: approval,
        paused_all: paused,
        monthly_token_budget: tokens ? Number.parseInt(tokens, 10) : null,
        monthly_cost_limit_usd: cost ? Number.parseFloat(cost) : null,
      })
      setMessage('Autonomy settings saved.')
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not save autonomy settings.')
    }
  }

  if (error && !loaded) {
    return (
      <div className="space-y-5">
        <SectionTitle title="Autonomy & safety" hint="Defaults for new agents. No level grants unlimited permissions." />
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <SectionTitle title="Autonomy & safety" hint="Defaults for new agents. No level grants unlimited permissions." />
      <div role="radiogroup" aria-label="Default autonomy level" className="space-y-1.5">
        {LEVELS.map(item => {
          const active = item.level === level
          return (
            <button
              key={item.level}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setLevel(item.level)}
              className={cn(
                'flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors',
                active ? 'border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)]' : 'border-[var(--phoson-hairline)] dashboard-hover',
              )}
            >
              <span className={cn('grid size-6 shrink-0 place-items-center rounded-md border text-[0.7rem] tabular-nums', active ? 'border-violet bg-violet text-white' : 'border-[var(--phoson-hairline)] text-muted-foreground')}>{item.level}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs font-medium">{item.name}</span>
                <span className="block text-[0.68rem] text-muted-foreground">{item.body}</span>
              </span>
            </button>
          )
        })}
      </div>
      <div className="space-y-4 border-t border-[var(--phoson-hairline)] pt-5">
        <ToggleRow id="autonomy-approval-live" label="Ask before sensitive actions" hint="External email, purchases, infrastructure changes and deletions always need approval." checked={approval} onChange={setApproval} />
        <ToggleRow id="autonomy-pause-live" label="Pause all agents" hint="Emergency stop: no agent starts new work until you resume." checked={paused} onChange={setPaused} />
        {paused && (
          <p className="flex items-center gap-1.5 text-[0.68rem] text-warning" role="status">
            <AlertTriangle className="size-3.5" />
            All agents are paused.
          </p>
        )}
      </div>
      <div className="grid gap-4 border-t border-[var(--phoson-hairline)] pt-5 sm:grid-cols-2">
        <Field label="Monthly token budget" htmlFor="budget-tokens-live">
          <Input id="budget-tokens-live" inputMode="numeric" value={tokens} onChange={e => setTokens(e.target.value.replace(/\D/g, ''))} className="h-9 text-xs tabular-nums md:text-xs" />
        </Field>
        <Field label="Monthly cost limit (USD)" htmlFor="budget-cost-live" hint="Agents pause when either limit is reached.">
          <Input id="budget-cost-live" inputMode="decimal" value={cost} onChange={e => setCost(e.target.value.replace(/[^\d.]/g, ''))} className="h-9 text-xs tabular-nums md:text-xs" />
        </Field>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-sm text-success">
          <span className="sr-only">Saved.</span>
          {message}
        </p>
      )}
      <div className="flex justify-end border-t border-[var(--phoson-hairline)] pt-4">
        <Button size="sm" onClick={() => void save()} disabled={!loaded}>
          Save changes
        </Button>
      </div>
    </div>
  )
}

export function AppearanceSection() {
  const { theme, setTheme } = useTheme()
  const options = [
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
    { value: 'system', label: 'System', icon: Monitor },
  ]
  return (
    <div className="space-y-5">
      <SectionTitle title="Appearance" hint="Applies immediately and is remembered in this browser." />
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-2">
        {options.map(({ value, label, icon: Icon }) => {
          const active = theme === value
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setTheme(value)}
              className={cn(
                'flex flex-col items-center gap-2 rounded-xl border px-3 py-4 text-xs transition-colors',
                active ? 'border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)] text-foreground' : 'border-[var(--phoson-hairline)] text-muted-foreground dashboard-hover hover:text-foreground',
              )}
            >
              <Icon className={cn('size-4', active && 'text-violet')} />
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function DataSection({ onAction }: { onAction: (message: string) => void }) {
  return (
    <div className="space-y-5">
      <SectionTitle title="Data" hint="Configuration and conversations live in PostgreSQL; shared memory is stored as Markdown." />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => onAction('Export to JSON is a preview; no file was created.')}>
          <Download />
          Export JSON
        </Button>
        <Button variant="outline" size="sm" onClick={() => onAction('Export to Markdown is a preview; no file was created.')}>
          <Download />
          Export Markdown
        </Button>
      </div>
      <div className="flex gap-2.5 rounded-xl border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] p-3 text-xs">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
        <p className="text-muted-foreground">
          <span className="font-medium text-foreground">Backups are not included.</span> You are responsible for backing up the server's data volumes.
        </p>
      </div>
      <div className="space-y-2 border-t border-[var(--phoson-hairline)] pt-5">
        <p className="text-xs font-medium text-danger">Danger zone</p>
        <div className="flex flex-col gap-3 rounded-xl border border-danger/35 p-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs">Delete all conversations</p>
            <p className="text-[0.68rem] text-muted-foreground">Shared memory is kept.</p>
          </div>
          <Button variant="outline" size="sm" className="border-danger/40 text-danger hover:bg-danger/10 hover:text-danger" onClick={() => onAction('Deleting conversations is disabled in the preview.')}>
            Delete conversations
          </Button>
        </div>
      </div>
    </div>
  )
}

export function AboutSection() {
  return (
    <div className="space-y-5">
      <SectionTitle title="About" hint="Version information and update status." />
      <VersionIndicator />
      <dl className="divide-y divide-[var(--phoson-hairline)] rounded-xl border border-[var(--phoson-hairline)] px-4 text-xs mt-4">
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-muted-foreground">Server</dt>
          <dd>Connected</dd>
        </div>
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-muted-foreground">Deployment</dt>
          <dd>Docker Compose · single port</dd>
        </div>
        <div className="flex justify-between gap-4 py-2.5">
          <dt className="text-muted-foreground">Updates</dt>
          <dd>Manual (check above)</dd>
        </div>
      </dl>
    </div>
  )
}
