import { useState, type ChangeEvent } from 'react'
import { LogOut, ShieldAlert } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, changePassword, sessionExpiresAt, type SessionUser } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Field, SettingsCard, SettingsGroups, invalidProps, useSave } from './controls'

type PasswordForm = { current: string; next: string; confirm: string }
type PasswordErrors = Partial<Record<keyof PasswordForm, string>>

const EMPTY: PasswordForm = { current: '', next: '', confirm: '' }

function validatePassword(form: PasswordForm): PasswordErrors {
  const errors: PasswordErrors = {}
  if (!form.current) errors.current = 'Enter your current password.'
  if (form.next.length < 12) errors.next = 'Use at least 12 characters.'
  else if (form.next.length > 128) errors.next = 'Use 128 characters or fewer.'
  else if (!form.next.trim()) errors.next = 'The password cannot be only spaces.'
  else if (form.next === form.current) errors.next = 'Choose a password different from the current one.'
  if (form.confirm !== form.next) errors.confirm = 'Passwords do not match.'
  return errors
}

function PasswordCard() {
  const { signOut } = useSession()
  const [form, setForm] = useState(EMPTY)
  const [errors, setErrors] = useState<PasswordErrors>({})
  const save = useSave()

  const set = (key: keyof PasswordForm) => (event: ChangeEvent<HTMLInputElement>) => {
    setForm(current => ({ ...current, [key]: event.target.value }))
    setErrors(current => ({ ...current, [key]: undefined }))
  }

  function submit() {
    const found = validatePassword(form)
    setErrors(found)
    if (Object.keys(found).length > 0) return
    save
      .run(() => changePassword(form.current, form.next).then(() => undefined))
      .then(() => {
        setForm(EMPTY)
        // The server revoked every session, this one included.
        return signOut({ revoke: false, reason: 'Your password was changed and every session was signed out. Sign in with your new password.' })
      })
      .catch((cause: unknown) => {
        if (!(cause instanceof ApiError)) return
        if (cause.status === 400) {
          save.setError('')
          setErrors({ current: 'Current password is incorrect.' })
        } else if (Object.keys(cause.fields).length > 0) {
          setErrors({ current: cause.fields.current_password, next: cause.fields.new_password })
        }
      })
  }

  return (
    <SettingsCard
      title="Password"
      hint="At least 12 characters. A long passphrase is easier to remember and harder to guess."
      onSubmit={submit}
      dirty={Boolean(form.current || form.next || form.confirm)}
      status={save.status}
      error={save.error}
      submitLabel="Change password"
      footerNote={
        <span className="flex items-center gap-1.5">
          <ShieldAlert className="size-3.5 shrink-0 text-warning" />
          This signs you out everywhere, including here.
        </span>
      }
    >
      {/* Lets password managers associate the new password with this account. */}
      <input type="text" name="username" autoComplete="username" value="" readOnly hidden />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Current password" htmlFor="password-current" error={errors.current}>
          <Input {...invalidProps('password-current', errors.current)} type="password" autoComplete="current-password" value={form.current} onChange={set('current')} className="h-9 text-xs md:text-xs" />
        </Field>
        <div className="hidden sm:block" />
        <Field label="New password" htmlFor="password-new" error={errors.next}>
          <Input {...invalidProps('password-new', errors.next)} type="password" autoComplete="new-password" maxLength={128} value={form.next} onChange={set('next')} className="h-9 text-xs md:text-xs" />
        </Field>
        <Field label="Confirm new password" htmlFor="password-confirm" error={errors.confirm}>
          <Input {...invalidProps('password-confirm', errors.confirm)} type="password" autoComplete="new-password" maxLength={128} value={form.confirm} onChange={set('confirm')} className="h-9 text-xs md:text-xs" />
        </Field>
      </div>
    </SettingsCard>
  )
}

function SessionCard({ user }: { user: SessionUser }) {
  const { signOut } = useSession()
  const expiresAt = sessionExpiresAt()
  const expires = expiresAt ? new Date(expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : null
  return (
    <SettingsCard title="This session" hint="Sessions last 12 hours, then you sign in again.">
      <div className="flex flex-col gap-3 text-xs sm:flex-row sm:items-center sm:justify-between">
        <dl className="space-y-1">
          <div className="flex gap-2">
            <dt className="text-muted-foreground">Signed in as</dt>
            <dd>{user.email}</dd>
          </div>
          {expires && (
            <div className="flex gap-2">
              <dt className="text-muted-foreground">Expires</dt>
              <dd>{expires}</dd>
            </div>
          )}
        </dl>
        <Button type="button" variant="outline" size="sm" className="self-start sm:self-auto" onClick={() => void signOut()}>
          <LogOut />
          Sign out
        </Button>
      </div>
    </SettingsCard>
  )
}

export function SecuritySection({ user }: { user: SessionUser }) {
  return (
    <SettingsGroups>
      <PasswordCard />
      <SessionCard user={user} />
    </SettingsGroups>
  )
}
