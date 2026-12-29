import { useEffect, useState } from 'react'
import { Link } from 'react-router'

import { Input } from '@/components/ui/input'
import { ApiError, getSafety, saveSafety, type Safety } from '@/lib/api'
import { ErrorText } from '@/components/ui/error-text'
import { Field, SettingsCard, ToggleRow, useSave } from './controls'

const dollars = (value: number) => `$${value.toFixed(2)}`

/** The brakes on the user's agents: pausing them and limiting what they spend. */
export function SafetySection() {
  const [saved, setSaved] = useState<Safety | null>(null)
  const [limit, setLimit] = useState('')
  const [loadError, setLoadError] = useState('')
  const pause = useSave()
  const save = useSave()

  useEffect(() => {
    getSafety().then(
      value => {
        setSaved(value)
        setLimit(value.monthly_limit_usd === null ? '' : String(value.monthly_limit_usd))
      },
      (cause: unknown) => setLoadError(cause instanceof ApiError ? cause.message : 'Could not load these settings.'),
    )
  }, [])

  if (!saved) {
    return (
      <SettingsCard title="Autonomy & safety">
        <p role={loadError ? 'alert' : 'status'} className={loadError ? 'text-xs text-danger' : 'text-xs text-muted-foreground'}>{loadError || 'Loading…'}</p>
      </SettingsCard>
    )
  }

  const amount = limit.trim() === '' ? null : Number(limit)
  // The bounds the server accepts; an endless number would be sent as "no limit".
  const invalid = amount !== null && !(amount >= 0.01 && amount <= 1_000_000)
  // One change at a time: each reply replaces everything shown.
  const busy = pause.status === 'saving' || save.status === 'saving'

  return (
    <fieldset disabled={busy} className="space-y-5">
      <legend className="sr-only">Autonomy and safety</legend>
      {saved.commands === 'other' && (
        <p role="note" className="rounded-lg border border-danger/40 p-3 text-xs text-muted-foreground">
          Agents run commands on a runner set up by hand (<code>SANDBOX_URL</code>). Phoson cannot tell whether anything
          isolates them.
        </p>
      )}
      {saved.commands === 'host' && (
        <div role="note" className="rounded-lg border border-danger/40 p-3 text-xs">
          <p className="font-medium text-danger">Agents run commands directly on this server</p>
          <p className="mt-1 text-muted-foreground">
            Nothing isolates them from its files, including Phoson’s own secrets, and there is no browser. Updates do not
            restart the host runner. To use the sandbox container, set <code>SANDBOX_URL=http://sandbox:8765</code> in <code>.env</code> and
            follow the deployment guide.
          </p>
        </div>
      )}
      <SettingsCard title="Autonomy & safety">
        <ToggleRow
          id="safety-pause"
          label="Pause all agents"
          hint="Stops what is running now. Nothing new starts until you resume."
          checked={saved.paused}
          onChange={paused => void pause.run(async () => setSaved(await saveSafety({ paused }))).catch(() => {})}
        />
        {pause.error && <ErrorText>{pause.error}</ErrorText>}
        <ToggleRow
          id="safety-learn"
          label="Learn from conversations"
          hint="When you are quiet for a while, your agent keeps what is worth remembering, and tidies it at night. Undo any change from its memory."
          checked={saved.learn ?? true}
          onChange={learn => void pause.run(async () => setSaved(await saveSafety({ learn }))).catch(() => {})}
        />
      </SettingsCard>
      <SettingsCard
        title="Monthly spending limit"
        onSubmit={() => {
          if (invalid) return save.setError('Enter an amount from 0.01 to 1,000,000, or leave it empty for no limit.')
          save.run(async () => setSaved(await saveSafety({ monthly_limit_usd: amount }))).catch(() => {})
        }}
        dirty={amount !== saved.monthly_limit_usd}
        status={save.status}
        error={save.error}
      >
        <Field label="Limit (USD)" htmlFor="safety-limit" hint="Leave empty for no limit. Checked before each run, so a run in progress can go over it.">
          <Input id="safety-limit" inputMode="decimal" value={limit} onChange={event => setLimit(event.target.value.replace(/[^\d.]/g, ''))} className="h-9 text-xs tabular-nums md:text-xs" />
        </Field>
        <p className="text-2xs text-muted-foreground">
          {dollars(saved.spent_usd)} spent this month.
          {saved.unpriced && ' Some models have no known price and are not counted.'}
          {' '}Subscriptions and local models cost nothing here.
        </p>
      </SettingsCard>
      <p className="text-2xs text-muted-foreground">
        To decide what agents may do without asking, set each tool to Allow, Ask or Deny in{' '}
        <Link to="/tools" className="underline underline-offset-2">Tools</Link>.
      </p>
    </fieldset>
  )
}
