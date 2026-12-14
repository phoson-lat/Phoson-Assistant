import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Check, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ApiError } from '@/lib/api'
import { cn } from '@/lib/utils'

/* Building blocks shared by the settings sections; styling follows Phoson-Desktop's settings dialog. */

export function SectionTitle({ title, hint, badge }: { title: string; hint?: string; badge?: ReactNode }) {
  return (
    <div>
      <h2 className="flex items-center gap-2 text-sm font-medium">
        {title}
        {badge}
      </h2>
      {hint && <p className="mt-0.5 text-[0.7rem] text-muted-foreground">{hint}</p>}
    </div>
  )
}

export function Field({ label, htmlFor, hint, error, children }: { label: string; htmlFor?: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-xs">
        {label}
      </Label>
      {children}
      {error ? (
        <p id={htmlFor ? `${htmlFor}-error` : undefined} className="text-[0.68rem] text-danger">
          {error}
        </p>
      ) : (
        hint && <p className="text-[0.68rem] text-muted-foreground">{hint}</p>
      )}
    </div>
  )
}

/** Accessibility props tying an input to its error message. */
export const invalidProps = (id: string, error?: string) => ({
  id,
  'aria-invalid': Boolean(error),
  'aria-describedby': error ? `${id}-error` : undefined,
})

export function ToggleRow({ id, label, hint, checked, onChange, disabled }: { id: string; label: string; hint: string; checked: boolean; onChange?: (value: boolean) => void; disabled?: boolean }) {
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

export function SimpleSelect({
  id,
  value,
  onChange,
  options,
  label,
  disabled,
}: {
  id?: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string; disabled?: boolean }[]
  label?: string
  disabled?: boolean
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} aria-label={label} className="h-9 w-full text-xs">
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-72">
        {options.map(option => (
          <SelectItem key={option.value} value={option.value} disabled={option.disabled} className="text-xs">
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export type SaveStatus = 'idle' | 'saving' | 'saved'

/** Runs a save, exposing progress and a short-lived "Saved" confirmation. */
export function useSave() {
  const [status, setStatus] = useState<SaveStatus>('idle')
  const [error, setError] = useState('')
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(timer.current), [])

  const run = useCallback(async (save: () => Promise<void>) => {
    window.clearTimeout(timer.current)
    setStatus('saving')
    setError('')
    try {
      await save()
      setStatus('saved')
      timer.current = window.setTimeout(() => setStatus('idle'), 2500)
    } catch (cause) {
      setStatus('idle')
      // Field-level problems are shown next to their inputs by the caller.
      if (!(cause instanceof ApiError && Object.keys(cause.fields).length > 0)) {
        setError(cause instanceof Error ? cause.message : 'Something went wrong. Try again.')
      }
      throw cause
    }
  }, [])

  return { status, error, setError, run }
}

/** Stacks settings groups with hairline separators. */
export function SettingsGroups({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-[var(--phoson-hairline)]">{children}</div>
}

/** A settings group with its own form and save button. */
export function SettingsCard({
  title,
  hint,
  children,
  onSubmit,
  dirty,
  status,
  error,
  submitLabel = 'Save changes',
  footerNote,
}: {
  title: string
  hint?: string
  children: ReactNode
  onSubmit?: () => void
  dirty?: boolean
  status?: SaveStatus
  error?: string
  submitLabel?: string
  footerNote?: ReactNode
}) {
  const content = (
    <>
      <div className="space-y-4">
        <SectionTitle title={title} hint={hint} />
        {children}
      </div>
      {onSubmit && (
        <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-h-4 text-[0.68rem]" aria-live="polite">
            {error ? (
              <span role="alert" className="text-danger">
                {error}
              </span>
            ) : status === 'saved' ? (
              <span className="flex items-center gap-1 text-success">
                <Check className="size-3.5" />
                Saved
              </span>
            ) : (
              <span className="text-muted-foreground">{footerNote}</span>
            )}
          </div>
          <Button type="submit" size="sm" disabled={!dirty || status === 'saving'} className="self-end sm:self-auto">
            {status === 'saving' && <Loader2 className="animate-spin" />}
            {status === 'saving' ? 'Saving…' : submitLabel}
          </Button>
        </div>
      )}
    </>
  )

  // Flat groups like Phoson-Desktop's settings; SettingsGroups separates them with hairlines.
  const className = 'py-5 first:pt-0 last:pb-0'
  if (!onSubmit) return <section className={className}>{content}</section>
  return (
    <form
      noValidate
      aria-label={title}
      className={className}
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      {content}
    </form>
  )
}

/** Shown in account sections when the development preview has no signed-in user. */
export function SignInRequired() {
  return (
    <div className={cn('rounded-xl border border-dashed border-[var(--phoson-hairline)] p-6 text-center text-xs text-muted-foreground')}>
      Sign in to manage your account. The development preview has no signed-in user.
    </div>
  )
}
