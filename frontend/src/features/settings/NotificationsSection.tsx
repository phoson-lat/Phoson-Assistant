import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { RotateCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError } from '@/lib/api'
import { ErrorText } from '@/components/ui/error-text'
import { Spinner } from '@/components/ui/spinner'
import { Field, SettingsCard, ToggleRow, useSave } from './controls'
import { toMinutes, type PreferencesState } from './preferences'

const DEFAULT_QUIET = { start: '22:00', end: '07:00' }

export function NotificationsSection({ prefs }: { prefs: PreferencesState }) {
  const { preferences, error: loadError, reload } = prefs
  const [enabled, setEnabled] = useState(true)
  const [quiet, setQuiet] = useState(false)
  const [start, setStart] = useState(DEFAULT_QUIET.start)
  const [end, setEnd] = useState(DEFAULT_QUIET.end)
  const [timeError, setTimeError] = useState('')
  const save = useSave()

  useEffect(() => {
    if (!preferences) return
    const saved = preferences.notifications
    setEnabled(saved.enabled)
    setQuiet(saved.quiet_hours !== null)
    setStart(saved.quiet_hours ? toMinutes(saved.quiet_hours.start) : DEFAULT_QUIET.start)
    setEnd(saved.quiet_hours ? toMinutes(saved.quiet_hours.end) : DEFAULT_QUIET.end)
  }, [preferences])

  if (!preferences) {
    return (
      <SettingsCard title="Notifications">
        {loadError ? (
          <div className="flex items-center justify-between gap-3 text-xs">
            <span role="alert" className="text-danger">
              {loadError}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={reload}>
              <RotateCw />
              Try again
            </Button>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner />
            Loading preferences…
          </p>
        )}
      </SettingsCard>
    )
  }

  const saved = preferences.notifications
  const quietHours = quiet ? { start, end } : null
  const dirty =
    enabled !== saved.enabled ||
    quiet !== (saved.quiet_hours !== null) ||
    (quiet && saved.quiet_hours !== null && (start !== toMinutes(saved.quiet_hours.start) || end !== toMinutes(saved.quiet_hours.end)))

  function submit() {
    if (quietHours && (!start || !end)) return setTimeError('Choose a start and an end time.')
    if (quietHours && start === end) return setTimeError('Start and end must be different.')
    setTimeError('')
    save.run(() => prefs.save({ notifications: { enabled, quiet_hours: quietHours } })).catch((cause: unknown) => {
      if (cause instanceof ApiError && Object.keys(cause.fields).length > 0) save.setError('Check the quiet hours and try again.')
    })
  }

  return (
    <SettingsCard
      title="Notifications"
      hint="When agents can interrupt you outside an active conversation."
      onSubmit={submit}
      dirty={Boolean(dirty)}
      status={save.status}
      error={save.error}
      footerNote={
        <>
          Delivered to your default channel.{' '}
          <Link to="/channels" className="text-violet-soft underline-offset-2 hover:underline">
            Change it in Channels
          </Link>
        </>
      }
    >
      <ToggleRow id="notify-enabled" label="Allow notifications" hint="Turn off to hear from agents only when you open a conversation." checked={enabled} onChange={setEnabled} />
      <div className="space-y-4 border-t border-hairline pt-4">
        <ToggleRow
          id="notify-quiet"
          label="Quiet hours"
          hint={`Hold non-urgent messages during these hours, in your time zone (${preferences.timezone.replace(/_/g, ' ')}).`}
          checked={quiet}
          onChange={value => {
            setQuiet(value)
            setTimeError('')
          }}
          disabled={!enabled}
        />
        {quiet && enabled && (
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-4">
              <Field label="From" htmlFor="quiet-from">
                <Input id="quiet-from" type="time" value={start} onChange={e => setStart(e.target.value)} aria-invalid={Boolean(timeError)} className="h-9 text-xs md:text-xs" />
              </Field>
              <Field label="To" htmlFor="quiet-to">
                <Input id="quiet-to" type="time" value={end} onChange={e => setEnd(e.target.value)} aria-invalid={Boolean(timeError)} className="h-9 text-xs md:text-xs" />
              </Field>
            </div>
            {timeError ? (
              <ErrorText className="text-2xs">
                {timeError}
              </ErrorText>
            ) : (
              start > end && <p className="text-2xs text-muted-foreground">Spans midnight, ending the next morning.</p>
            )}
          </div>
        )}
      </div>
    </SettingsCard>
  )
}
