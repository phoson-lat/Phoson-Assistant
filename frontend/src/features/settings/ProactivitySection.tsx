import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, briefNow, checkNow, deleteNote, getProactivity, saveProactivity, type Proactivity, type ProactivitySettings } from '@/lib/api'
import { relativeTime } from '@/lib/conversations'
import { Field, SettingsCard, SimpleSelect, ToggleRow, useSave } from './controls'

const INTERVALS = [15, 30, 60, 120, 240, 1440]
const interval = (minutes: number) => (minutes === 1440 ? 'Once a day' : minutes >= 60 ? `Every ${minutes / 60} h` : `Every ${minutes} min`)
const hours = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ value: String(from + i), label: `${String(from + i).padStart(2, '0')}:00` }))

const settingsOf = (value: Proactivity): ProactivitySettings => ({
  enabled: value.enabled,
  watch: value.watch,
  suggestions: value.suggestions,
  interval_minutes: value.interval_minutes,
  start_hour: value.start_hour,
  end_hour: value.end_hour,
  daily_budget_usd: value.daily_budget_usd,
  brief_enabled: value.brief_enabled ?? false,
  brief_hour: value.brief_hour ?? 8,
  brief_voice: value.brief_voice ?? false,
  background_sources: value.background_sources ?? [],
})

export function ProactivitySection() {
  const [saved, setSaved] = useState<Proactivity | null>(null)
  const [draft, setDraft] = useState<ProactivitySettings | null>(null)
  const [loadError, setLoadError] = useState('')
  const [checked, setChecked] = useState('')
  const save = useSave()

  const show = useCallback((value: Proactivity) => {
    setSaved(value)
    setDraft(settingsOf(value))
  }, [])

  useEffect(() => {
    getProactivity().then(show, (cause: unknown) => setLoadError(cause instanceof ApiError ? cause.message : 'Could not load these settings.'))
  }, [show])

  if (!saved || !draft) {
    return (
      <SettingsCard title="Proactivity">
        <p role={loadError ? 'alert' : 'status'} className={loadError ? 'text-xs text-danger' : 'text-xs text-muted-foreground'}>{loadError || 'Loading…'}</p>
      </SettingsCard>
    )
  }

  const change = (part: Partial<ProactivitySettings>) => setDraft({ ...draft, ...part })
  const dirty = JSON.stringify(draft) !== JSON.stringify(settingsOf(saved))

  function submit() {
    if (draft!.start_hour >= draft!.end_hour) return save.setError('The start hour must be before the end hour.')
    save.run(async () => show(await saveProactivity(draft!))).catch(() => {})
  }

  const reads = draft.background_sources ?? []
  const toggleSource = (id: number, on: boolean) => change({ background_sources: on ? [...reads, id] : reads.filter(item => item !== id) })

  async function forget(id: number) {
    try {
      await deleteNote(id)
      setSaved(current => current && { ...current, notes: current.notes?.filter(note => note.id !== id) })
    } catch (cause) {
      setChecked(cause instanceof ApiError ? cause.message : 'Could not delete the note.')
    }
  }

  async function check(brief = false) {
    setChecked('')
    try {
      const result = await (brief ? briefNow() : checkNow())
      setSaved(result)
      setChecked(brief ? 'Preparing your brief.' : 'Checking now. You will only hear from your agent if something deserves it.')
    } catch (cause) {
      setChecked(cause instanceof ApiError ? cause.message : 'Could not start the check.')
    }
  }

  return (
    <SettingsCard
      title="Proactivity"
      hint="Your agent looks around on its own and tells you when something needs you. It only reads and proposes."
      onSubmit={submit}
      dirty={dirty}
      status={save.status}
      error={save.error}
    >
      <ToggleRow id="proactive-enabled" label="Check on its own" hint="Each check uses your model, so it costs money even when it finds nothing." checked={draft.enabled} onChange={enabled => change({ enabled })} />
      <Field label="What to watch" htmlFor="proactive-watch" hint="In your own words.">
        <textarea
          id="proactive-watch"
          rows={4}
          maxLength={4000}
          value={draft.watch}
          onChange={event => change({ watch: event.target.value })}
          placeholder="Pull requests waiting for my review, failing builds, anything urgent from customers…"
          className="w-full rounded-md border border-[var(--dashboard-border)] bg-transparent px-3 py-2 text-xs"
        />
      </Field>
      <ToggleRow id="proactive-suggestions" label="Suggest new things" hint="Once a day, up to three ideas from your conversations, events and connected services. Nothing is done until you accept one." checked={draft.suggestions} onChange={suggestions => change({ suggestions })} />
      <div className="grid grid-cols-2 gap-4">
        <Field label="How often">
          <SimpleSelect label="How often" value={String(draft.interval_minutes)} onChange={value => change({ interval_minutes: Number(value) })} options={INTERVALS.map(minutes => ({ value: String(minutes), label: interval(minutes) }))} />
        </Field>
        <Field label="Daily limit (USD)" htmlFor="proactive-budget" hint="No checks once reached.">
          <Input id="proactive-budget" type="number" min={0.05} max={100} step={0.05} value={draft.daily_budget_usd} onChange={event => change({ daily_budget_usd: Number(event.target.value) })} className="h-9 text-xs md:text-xs" />
        </Field>
        <Field label="From">
          <SimpleSelect label="From" value={String(draft.start_hour)} onChange={value => change({ start_hour: Number(value) })} options={hours(0, 23)} />
        </Field>
        <Field label="To">
          <SimpleSelect label="To" value={String(draft.end_hour)} onChange={value => change({ end_hour: Number(value) })} options={hours(1, 24)} />
        </Field>
      </div>
      <ToggleRow id="proactive-brief" label="Morning brief" hint="Once a day: meetings, messages to answer, work waiting for you and what is failing. It runs even with checks off." checked={draft.brief_enabled ?? false} onChange={brief_enabled => change({ brief_enabled })} />
      {draft.brief_enabled && (
        <div className="space-y-3">
          <Field label="Brief at">
            <SimpleSelect label="Brief at" value={String(draft.brief_hour ?? 8)} onChange={value => change({ brief_hour: Number(value) })} options={hours(0, 23)} />
          </Field>
          <ToggleRow id="proactive-brief-voice" label="Also as a voice note" hint="On Telegram, after the text." checked={draft.brief_voice ?? false} onChange={brief_voice => change({ brief_voice })} />
        </div>
      )}
      {!!saved.sources?.length && (
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium">What checks and briefs can read</legend>
          <p className="text-[0.68rem] text-muted-foreground">Turned on, their read-only tools run in the background without asking. Tools set to Deny stay off.</p>
          {saved.sources.map(source => (
            <ToggleRow key={source.id} id={`proactive-source-${source.id}`} label={source.name} hint={source.read_tools ? `${source.read_tools} read-only ${source.read_tools === 1 ? 'tool' : 'tools'}` : 'No read-only tools; reconnect it if it should have some.'} checked={reads.includes(source.id)} onChange={on => toggleSource(source.id, on)} />
          ))}
        </fieldset>
      )}
      {!!saved.notes?.length && (
        <div className="space-y-1">
          <p className="text-xs font-medium">Your agent's pending notes</p>
          <ul className="space-y-1">
            {saved.notes.map(note => (
              <li key={note.id} className="flex items-start justify-between gap-3 text-[0.68rem]">
                <span>{note.content}</span>
                <button type="button" onClick={() => void forget(note.id)} className="shrink-0 text-violet-soft underline-offset-2 hover:underline" aria-label={`Delete note: ${note.content}`}>Delete</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[0.68rem] text-muted-foreground">
        Quiet hours in Notifications also apply to checks, not to the brief. Only tools a service marks as read-only are used in the background.
        The daily limit needs a model with a known price.
        {!saved.telegram && ' Link Telegram in Channels to be told there.'}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" variant="outline" onClick={() => void check()} disabled={dirty}>Check now</Button>
        <Button type="button" size="sm" variant="outline" onClick={() => void check(true)} disabled={dirty}>Brief me now</Button>
        <span className="text-[0.68rem] text-muted-foreground" aria-live="polite">
          {checked || (saved.last_check_at ? `Last check ${relativeTime(saved.last_check_at)}` : 'No checks yet')}
        </span>
        {saved.conversation_id !== null && (
          <Link to={`/chat/${saved.conversation_id}`} className="text-[0.68rem] text-violet-soft underline-offset-2 hover:underline">See the checks</Link>
        )}
      </div>
    </SettingsCard>
  )
}
