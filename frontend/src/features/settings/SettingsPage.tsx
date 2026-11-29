import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { useTheme } from 'next-themes'
import { AlertTriangle, Bell, Check, Cpu, Database, Download, Info, Monitor, Moon, Palette, ShieldCheck, Sun, User } from 'lucide-react'

import { Notice, useNotice } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'

/* Sections and controls follow Phoson-Desktop's settings-dialog.tsx; sections are tabs so the app keeps a single sidebar. */

type SectionId = 'profile' | 'models' | 'autonomy' | 'notifications' | 'appearance' | 'data' | 'about'

const SECTIONS: { id: SectionId; label: string; icon: ComponentType<{ className?: string }> }[] = [
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'models', label: 'Models', icon: Cpu },
  { id: 'autonomy', label: 'Autonomy & safety', icon: ShieldCheck },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'data', label: 'Data', icon: Database },
  { id: 'about', label: 'About', icon: Info },
]

function SectionTitle({ title, hint }: { title: string; hint?: string }) {
  return (
    <div>
      <h2 className="text-sm font-medium">
        {title}
      </h2>
      {hint && <p className="mt-0.5 text-[0.7rem] text-muted-foreground">{hint}</p>}
    </div>
  )
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-xs">
        {label}
      </Label>
      {children}
      {hint && <p className="text-[0.68rem] text-muted-foreground">{hint}</p>}
    </div>
  )
}

function ToggleRow({ id, label, hint, checked, onChange, disabled }: { id: string; label: string; hint: string; checked: boolean; onChange?: (value: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <Label htmlFor={id} className="text-xs">
          {label}
        </Label>
        <p className="mt-0.5 text-[0.68rem] text-muted-foreground">{hint}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  )
}

function SimpleSelect({ id, value, onChange, options, label }: { id?: string; value: string; onChange: (value: string) => void; options: { value: string; label: string; disabled?: boolean }[]; label?: string }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} aria-label={label} className="h-9 w-full text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map(option => (
          <SelectItem key={option.value} value={option.value} disabled={option.disabled} className="text-xs">
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/* ── Sections ────────────────────────────────────────────────────────────── */

function ProfileSection() {
  const [name, setName] = useState('Administrator')
  const [email, setEmail] = useState('admin@example.com')
  const [language, setLanguage] = useState('en')
  const [timezone, setTimezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')
  const initials = name.trim().split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase() || '?'
  return (
    <div className="space-y-5">
      <SectionTitle title="Profile" hint="The single administrator account for this instance." />
      <div className="flex items-center gap-3">
        <div className="grid size-12 place-items-center rounded-full border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] text-sm font-medium">{initials}</div>
        <div className="text-xs text-muted-foreground">Administrator · single-user instance</div>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Display name" htmlFor="profile-name">
          <Input id="profile-name" value={name} onChange={e => setName(e.target.value)} className="h-9 text-xs md:text-xs" />
        </Field>
        <Field label="Email" htmlFor="profile-email" hint="Used for account recovery once authentication exists.">
          <Input id="profile-email" type="email" value={email} onChange={e => setEmail(e.target.value)} className="h-9 text-xs md:text-xs" />
        </Field>
        <Field label="Language" htmlFor="profile-language">
          <SimpleSelect
            id="profile-language"
            value={language}
            onChange={setLanguage}
            options={[
              { value: 'en', label: 'English' },
              { value: 'es', label: 'Español (coming soon)', disabled: true },
            ]}
          />
        </Field>
        <Field label="Time zone" htmlFor="profile-timezone" hint="Schedules and quiet hours use this time zone.">
          <Input id="profile-timezone" value={timezone} onChange={e => setTimezone(e.target.value)} className="h-9 text-xs md:text-xs" />
        </Field>
      </div>
    </div>
  )
}

const MODELS: Record<string, string[]> = {
  anthropic: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
  openai: ['gpt-5', 'gpt-5-mini'],
  openrouter: ['anthropic/claude-sonnet-5-5', 'openai/gpt-5'],
}

function ModelsSection() {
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

function AutonomySection() {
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

function NotificationsSection() {
  const [quiet, setQuiet] = useState(true)
  const [from, setFrom] = useState('22:00')
  const [to, setTo] = useState('07:00')
  const [digest, setDigest] = useState(true)
  const [failures, setFailures] = useState(true)
  return (
    <div className="space-y-5">
      <SectionTitle title="Notifications" hint="When and how agents interrupt you." />
      <p className="text-xs text-muted-foreground">
        Notifications are delivered to your default channel.{' '}
        <Link to="/channels" className="text-violet-soft underline-offset-2 hover:underline">
          Change it in Channels
        </Link>
        .
      </p>
      <ToggleRow id="notify-quiet" label="Quiet hours" hint="Hold non-urgent messages; approvals still come through." checked={quiet} onChange={setQuiet} />
      {quiet && (
        <div className="grid grid-cols-2 gap-4">
          <Field label="From" htmlFor="quiet-from">
            <Input id="quiet-from" type="time" value={from} onChange={e => setFrom(e.target.value)} className="h-9 text-xs md:text-xs" />
          </Field>
          <Field label="To" htmlFor="quiet-to">
            <Input id="quiet-to" type="time" value={to} onChange={e => setTo(e.target.value)} className="h-9 text-xs md:text-xs" />
          </Field>
        </div>
      )}
      <div className="space-y-4 border-t border-[var(--phoson-hairline)] pt-5">
        <ToggleRow id="notify-digest" label="Daily digest" hint="One summary of completed tasks at the end of the day." checked={digest} onChange={setDigest} />
        <ToggleRow id="notify-failures" label="Task failures" hint="Tell me immediately when a task fails after its retries." checked={failures} onChange={setFailures} />
      </div>
    </div>
  )
}

function AppearanceSection() {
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

function DataSection({ onAction }: { onAction: (message: string) => void }) {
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

function AboutSection() {
  const rows = [
    ['Version', '0.1.0 (preview)'],
    ['Server', 'Not connected'],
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
      <Button variant="outline" size="sm" asChild>
        <Link to="/onboarding">Open setup preview</Link>
      </Button>
    </div>
  )
}

/* ── Page ────────────────────────────────────────────────────────────────── */

const SAVES: SectionId[] = ['profile', 'models', 'autonomy', 'notifications']

export default function SettingsPage() {
  const { section = 'profile' } = useParams()
  const { notice, setNotice, clear } = useNotice()

  // Clear preview notices when switching sections.
  useEffect(() => clear(), [section]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!SECTIONS.some(item => item.id === section)) return <Navigate to="/settings" replace />
  const current = section as SectionId

  return (
    <section className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-8 sm:py-10" aria-labelledby="settings-title">
      <h1 id="settings-title" className="phoson-text-in text-3xl font-semibold tracking-tight">
        Settings
      </h1>
      <nav aria-label="Settings sections" className="-mx-1 mt-6 flex gap-0.5 overflow-x-auto border-b border-[var(--dashboard-border)] px-1">
        {SECTIONS.map(({ id, label, icon: Icon }) => {
          const active = id === current
          return (
            <Link
              key={id}
              to={`/settings/${id}`}
              aria-current={active ? 'page' : undefined}
              className={cn(
                '-mb-px flex shrink-0 items-center gap-2 border-b-2 px-2.5 py-2 text-[0.8125rem] transition-colors',
                active ? 'border-violet text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon className={cn('size-3.5 shrink-0', active ? 'text-violet' : 'opacity-70')} />
              <span className="truncate">{label}</span>
            </Link>
          )
        })}
      </nav>

      <div key={current} className="phoson-step-in pt-6">
        <div className="max-w-xl">
          {current === 'profile' && <ProfileSection />}
          {current === 'models' && <ModelsSection />}
          {current === 'autonomy' && <AutonomySection />}
          {current === 'notifications' && <NotificationsSection />}
          {current === 'appearance' && <AppearanceSection />}
          {current === 'data' && <DataSection onAction={setNotice} />}
          {current === 'about' && <AboutSection />}

          {SAVES.includes(current) && (
            <div className="mt-6 flex justify-end border-t border-[var(--phoson-hairline)] pt-4">
              <Button size="sm" onClick={() => setNotice('Settings are a preview and were not saved.')}>
                Save changes
              </Button>
            </div>
          )}
          <Notice message={notice} onDismiss={clear} className="mt-4" />
        </div>
      </div>
    </section>
  )
}
