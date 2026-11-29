import { useEffect, useState } from 'react'
import { useTheme } from 'next-themes'
import { AlertTriangle, Check, Download, Monitor, Moon, Sun } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { Field, SectionTitle, SimpleSelect, ToggleRow } from './controls'

/* Sections without a server API yet: they work in the page but nothing is saved. */

const MODELS: Record<string, string[]> = {
  anthropic: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
  openai: ['gpt-5', 'gpt-5-mini'],
  openrouter: ['anthropic/claude-sonnet-5-5', 'openai/gpt-5'],
}

export function ModelsSection() {
  const [provider, setProvider] = useState('anthropic')
  const [primary, setPrimary] = useState(MODELS.anthropic[0])
  const [fast, setFast] = useState(MODELS.anthropic[2])
  useEffect(() => {
    setPrimary(MODELS[provider][0])
    setFast(MODELS[provider][MODELS[provider].length - 1])
  }, [provider])
  const modelOptions = MODELS[provider].map(value => ({ value, label: value }))
  return (
    <div className="space-y-5">
      <SectionTitle title="Models" hint="Providers compatible with phoson_llm. Requests to external providers leave your infrastructure." />
      <Field label="Provider" htmlFor="models-provider">
        <SimpleSelect
          id="models-provider"
          value={provider}
          onChange={setProvider}
          options={[
            { value: 'anthropic', label: 'Anthropic' },
            { value: 'openai', label: 'OpenAI' },
            { value: 'openrouter', label: 'OpenRouter' },
          ]}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Primary model" htmlFor="models-primary" hint="Planning and execution.">
          <SimpleSelect id="models-primary" value={primary} onChange={setPrimary} options={modelOptions} />
        </Field>
        <Field label="Fast model" htmlFor="models-fast" hint="Event relevance and risk classification.">
          <SimpleSelect id="models-fast" value={fast} onChange={setFast} options={modelOptions} />
        </Field>
      </div>
      <div className="rounded-xl border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] p-4">
        <p className="text-xs font-medium">Required capabilities</p>
        <ul className="mt-2 space-y-1.5 text-xs">
          {['Tool calling', 'Structured output', 'Image input'].map(capability => (
            <li key={capability} className="flex items-center gap-2">
              <Check className="size-3.5 text-success" />
              {capability}
            </li>
          ))}
        </ul>
        <p className="mt-3 text-[0.68rem] text-muted-foreground">If a selected model loses a required capability, you will be asked to switch models.</p>
      </div>
      <p className="text-[0.68rem] text-muted-foreground">API keys are configured on the server through environment variables and are never entered in the browser.</p>
    </div>
  )
}

const LEVELS = [
  { level: 0, name: 'Reactive', body: 'Only responds to your requests.' },
  { level: 1, name: 'Observer', body: 'Watches events and sends notifications.' },
  { level: 2, name: 'Advisor', body: 'Investigates and proposes actions.' },
  { level: 3, name: 'Executor', body: 'Runs actions you have authorized.' },
  { level: 4, name: 'Autonomous', body: 'Plans and acts within your policies.' },
]

export function AutonomySection() {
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
  const rows = [
    ['Version', '0.1.0 (preview)'],
    ['Server', 'Connected'],
    ['Deployment', 'Docker Compose · single port'],
    ['Updates', 'Manual'],
  ]
  return (
    <div className="space-y-5">
      <SectionTitle title="About" />
      <dl className="divide-y divide-[var(--phoson-hairline)] rounded-xl border border-[var(--phoson-hairline)] px-4 text-xs">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
