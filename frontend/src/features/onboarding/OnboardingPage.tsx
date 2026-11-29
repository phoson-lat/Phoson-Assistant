import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Check, ChevronLeft, ChevronRight, CircleAlert, Loader2, RotateCw, ShieldAlert, ShieldCheck, X } from 'lucide-react'

import { PhosonLogo } from '@/components/phoson-logo'
import { ThemeToggle } from '@/components/theme-toggle'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, completeSetup, getSetupStatus, type SetupResult } from '@/lib/api'
import { cn } from '@/lib/utils'

// Layout and motion follow Phoson-Desktop's features/onboarding.tsx.
const STEPS = ['Welcome', 'Setup code', 'Account', 'Review'] as const
const ANIM = 'phoson-text-in'
const at = (ms: number) => ({ animationDelay: `${ms}ms` })

// Client-side checks mirror the server schema so most mistakes never leave the page.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_PATTERN = /^[0-9+\-(). ]{3,32}$/
const SETUP_CODE_COMMAND = 'backend --ttl-hours 1'

const features = [
  { title: 'Self-hosted', body: 'Runs on your own infrastructure behind a single TLS port.' },
  { title: 'One administrator', body: 'Start with a single owner account for this instance.' },
  { title: 'Agent workspace', body: 'Build and manage AI agents from one place.' },
]

type Field = 'code' | 'display_name' | 'email' | 'phone' | 'password' | 'confirm'
type Errors = Partial<Record<Field, string>>
type Form = Record<Field, string>

/** Which step owns each field, so server errors can send people back to fix them. */
const FIELD_STEP: Record<Field, number> = { code: 1, display_name: 2, email: 2, phone: 2, password: 2, confirm: 2 }

const EMPTY_FORM: Form = { code: '', display_name: '', email: '', phone: '', password: '', confirm: '' }

function validate(step: number, form: Form): Errors {
  const errors: Errors = {}
  if (step === 1) {
    const code = form.code.trim()
    if (code.length < 32 || code.length > 256) errors.code = 'Paste the full setup code printed by the server.'
  }
  if (step === 2) {
    const name = form.display_name.trim()
    if (!name) errors.display_name = 'Enter a display name.'
    else if (name.length > 100) errors.display_name = 'Use 100 characters or fewer.'
    const email = form.email.trim()
    if (email.length > 254 || !EMAIL_PATTERN.test(email)) errors.email = 'Enter a valid email address.'
    const phone = form.phone.trim()
    if (phone && !PHONE_PATTERN.test(phone)) errors.phone = 'Use digits and + - ( ) . only.'
    if (form.password.length < 12) errors.password = 'Use at least 12 characters.'
    else if (form.password.length > 1024) errors.password = 'Use 1024 characters or fewer.'
    if (form.confirm !== form.password) errors.confirm = 'Passwords do not match.'
  }
  return errors
}

function Note({ title, tone = 'warning', children }: { title: string; tone?: 'warning' | 'danger'; children: ReactNode }) {
  const Icon = tone === 'danger' ? CircleAlert : ShieldAlert
  return (
    <div className="flex gap-3 rounded-[var(--radius)] border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] p-3.5">
      <Icon className={cn('mt-0.5 size-4 shrink-0', tone === 'danger' ? 'text-danger' : 'text-warning')} />
      <div className="min-w-0 text-[0.8125rem]">
        <p className="font-medium">{title}</p>
        <div className="mt-0.5 text-muted-foreground">{children}</div>
      </div>
    </div>
  )
}

function FormField({ id, label, hint, error, children }: { id: string; label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-danger">
          {error}
        </p>
      ) : (
        hint && (
          <p id={`${id}-hint`} className="text-xs text-muted-foreground">
            {hint}
          </p>
        )
      )}
    </div>
  )
}

function StepHeading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <h1 id="onboarding-title" className={cn(ANIM, 'text-3xl font-semibold tracking-tight')} style={at(60)}>
        {title}
      </h1>
      <p className={cn(ANIM, 'text-sm text-muted-foreground')} style={at(140)}>
        {children}
      </p>
    </div>
  )
}

type ServerState = 'loading' | 'ready' | 'completed' | 'unreachable'

export default function OnboardingPage() {
  const [server, setServer] = useState<ServerState>('loading')
  const [step, setStep] = useState(0)
  const [form, setForm] = useState<Form>(EMPTY_FORM)
  const [errors, setErrors] = useState<Errors>({})
  const [formError, setFormError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [created, setCreated] = useState<SetupResult | null>(null)

  const checkStatus = useCallback(() => {
    setServer('loading')
    getSetupStatus()
      .then(status => setServer(status.completed ? 'completed' : 'ready'))
      .catch(() => setServer('unreachable'))
  }, [])

  useEffect(checkStatus, [checkStatus])

  const update = (field: Field) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setForm(current => ({ ...current, [field]: event.target.value }))
    setErrors(current => ({ ...current, [field]: undefined }))
  }

  /** Shared props for a validated input: ties it to its message for screen readers. */
  const inputProps = (field: Field, id: string) => ({
    id,
    value: form[field],
    onChange: update(field),
    'aria-invalid': Boolean(errors[field]),
    'aria-describedby': errors[field] ? `${id}-error` : `${id}-hint`,
  })

  function go(to: number) {
    setFormError('')
    setStep(to)
  }

  function next() {
    const found = validate(step, form)
    setErrors(found)
    if (Object.keys(found).length === 0) go(step + 1)
  }

  async function submit() {
    setSubmitting(true)
    setFormError('')
    try {
      const phone = form.phone.trim()
      const result = await completeSetup({
        code: form.code.trim(),
        display_name: form.display_name.trim(),
        email: form.email.trim(),
        password: form.password,
        phone: phone || null,
      })
      // Drop the secrets from memory as soon as the server has them.
      setForm(current => ({ ...current, code: '', password: '', confirm: '' }))
      setCreated(result)
    } catch (error) {
      const apiError = error instanceof ApiError ? error : new ApiError(0, 'Something went wrong. Try again.')
      const fieldErrors = Object.fromEntries(Object.entries(apiError.fields).filter(([field]) => field in FIELD_STEP)) as Errors
      if (apiError.status === 400) {
        // The only 400 is an unusable code: unknown, expired, consumed, or setup already done elsewhere.
        setErrors({ code: `${apiError.message}. Generate a new code on the server and try again.` })
        go(1)
      } else if (Object.keys(fieldErrors).length > 0) {
        setErrors(fieldErrors)
        go(Math.min(...Object.keys(fieldErrors).map(field => FIELD_STEP[field as Field])))
      } else {
        setFormError(apiError.message)
      }
    } finally {
      setSubmitting(false)
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (step === STEPS.length - 1) void submit()
    else next()
  }

  const finished = created !== null || server === 'completed'

  return (
    <div className="dashboard-shell-overlay min-h-full overflow-y-auto">
      <form noValidate onSubmit={onSubmit} className="mx-auto flex min-h-full w-full max-w-6xl flex-col px-6 py-6 sm:px-10 lg:px-14">
        {/* ── Header ─────────────────────────────────────────────────── */}
        <header className="phoson-text-in flex items-center gap-3">
          <PhosonLogo size={22} showText={false} />
          <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {finished ? (
              <span className="text-foreground">Setup complete</span>
            ) : (
              <>
                {/* The progress dots already convey position on narrow screens. */}
                <span className="hidden sm:inline">
                  Step {step + 1} of {STEPS.length}
                  <span className="mx-2 opacity-40">/</span>
                </span>
                <span className="text-foreground">{STEPS[step]}</span>
              </>
            )}
          </div>
          <div className="flex gap-1.5" aria-hidden>
            {STEPS.map((label, i) => (
              <span
                key={label}
                className={cn(
                  'h-1.5 rounded-full transition-all duration-300',
                  finished || i <= step ? 'w-6 bg-violet' : 'w-4 bg-[var(--dashboard-border)]',
                  !finished && i === step && 'phoson-dot-fill',
                )}
              />
            ))}
          </div>
          <ThemeToggle />
          <Link
            to="/chat"
            title="Skip to the app preview"
            aria-label="Skip to the app preview"
            className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors dashboard-hover hover:text-foreground"
          >
            <X className="size-4" />
          </Link>
        </header>

        {/* ── Content (key replays the entrance animations) ─────────────── */}
        <main className={cn('flex flex-1 py-10', step === 0 || finished ? 'items-center' : 'items-start')}>
          <div key={finished ? 'done' : step} className="w-full">
            {finished && (
              <div className="max-w-xl space-y-8">
                <ShieldCheck className="phoson-pop size-12 text-success" />
                <StepHeading title={created ? 'Your instance is ready' : 'Setup already completed'}>
                  {created
                    ? `${created.display_name} is now the administrator of this Phoson instance.`
                    : 'This instance already has an administrator. Setup can only be completed once.'}
                </StepHeading>
                {created && (
                  <dl className={cn(ANIM, 'divide-y divide-[var(--phoson-hairline)] border-y border-[var(--phoson-hairline)] text-sm')} style={at(220)}>
                    <div className="flex justify-between gap-4 py-3">
                      <dt className="text-muted-foreground">Administrator</dt>
                      <dd className="truncate">{created.display_name}</dd>
                    </div>
                    <div className="flex justify-between gap-4 py-3">
                      <dt className="text-muted-foreground">Email</dt>
                      <dd className="truncate">{created.email}</dd>
                    </div>
                  </dl>
                )}
              </div>
            )}

            {!finished && step === 0 && (
              <div className="grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div className="space-y-6">
                  <PhosonLogo size={96} animated showText={false} className="phoson-pop" />
                  <h1 id="onboarding-title" className={cn(ANIM, 'text-4xl font-semibold leading-tight tracking-tight sm:text-5xl')} style={at(80)}>
                    Welcome to Phoson
                  </h1>
                  <p className={cn(ANIM, 'max-w-lg text-base text-muted-foreground')} style={at(180)}>
                    Create the administrator account for this self-hosted instance. You will need the one-time setup code printed by the server.
                  </p>
                  {server === 'unreachable' && (
                    <div className={ANIM} style={at(240)}>
                      <Note title="Cannot reach the server" tone="danger">
                        <p>Setup needs the Phoson server. Check that it is running, then try again.</p>
                        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={checkStatus}>
                          <RotateCw />
                          Try again
                        </Button>
                      </Note>
                    </div>
                  )}
                </div>
                <ul className="space-y-6 lg:pl-10">
                  {features.map((feature, i) => (
                    <li key={feature.title} className={cn(ANIM, 'flex gap-4')} style={at(260 + i * 90)}>
                      <Check className="mt-1 size-4 shrink-0 text-violet" />
                      <div>
                        <div className="text-sm font-medium">{feature.title}</div>
                        <div className="text-sm text-muted-foreground">{feature.body}</div>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {!finished && step === 1 && (
              <div className="max-w-xl space-y-8">
                <StepHeading title="Enter your setup code">
                  The code proves you control the server. It is valid once and expires after the time chosen when it was issued.
                </StepHeading>
                <div className={cn(ANIM, 'space-y-3')} style={at(220)}>
                  <p className="text-[0.8125rem] text-muted-foreground">Run this command on the server to print a new code:</p>
                  <pre className="overflow-x-auto rounded-[var(--radius)] border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] px-3.5 py-2.5 font-mono text-xs">
                    {SETUP_CODE_COMMAND}
                  </pre>
                </div>
                <div className={ANIM} style={at(280)}>
                  <FormField id="setup-code" label="Setup code" hint="Paste the code exactly as printed." error={errors.code}>
                    <Input
                      {...inputProps('code', 'setup-code')}
                      type="password"
                      autoComplete="one-time-code"
                      spellCheck={false}
                      autoFocus
                      className="font-mono"
                    />
                  </FormField>
                </div>
              </div>
            )}

            {!finished && step === 2 && (
              <div className="max-w-xl space-y-8">
                <StepHeading title="Administrator account">This account owns the instance and signs in to manage agents, channels and integrations.</StepHeading>
                <div className={cn(ANIM, 'grid gap-4 sm:grid-cols-2')} style={at(220)}>
                  <FormField id="admin-name" label="Display name" error={errors.display_name}>
                    <Input {...inputProps('display_name', 'admin-name')} autoComplete="name" maxLength={100} autoFocus placeholder="Your name" />
                  </FormField>
                  <FormField id="admin-email" label="Email address" error={errors.email}>
                    <Input {...inputProps('email', 'admin-email')} type="email" autoComplete="email" maxLength={254} placeholder="you@example.com" />
                  </FormField>
                  <FormField id="admin-phone" label="Phone (optional)" hint="Used for contact only." error={errors.phone}>
                    <Input {...inputProps('phone', 'admin-phone')} type="tel" autoComplete="tel" maxLength={32} placeholder="+52 55 1234 5678" />
                  </FormField>
                  <div className="hidden sm:block" />
                  <FormField id="admin-password" label="Password" hint="At least 12 characters." error={errors.password}>
                    <Input {...inputProps('password', 'admin-password')} type="password" autoComplete="new-password" maxLength={1024} />
                  </FormField>
                  <FormField id="admin-confirm" label="Confirm password" error={errors.confirm}>
                    <Input {...inputProps('confirm', 'admin-confirm')} type="password" autoComplete="new-password" maxLength={1024} />
                  </FormField>
                </div>
              </div>
            )}

            {!finished && step === 3 && (
              <div className="max-w-xl space-y-8">
                <StepHeading title="Review and create">Check the details below. The setup code is used up when the account is created.</StepHeading>
                <dl className={cn(ANIM, 'divide-y divide-[var(--phoson-hairline)] border-y border-[var(--phoson-hairline)] text-sm')} style={at(220)}>
                  {[
                    ['Administrator', form.display_name.trim()],
                    ['Email', form.email.trim()],
                    ['Phone', form.phone.trim() || 'Not provided'],
                    ['Password', '•'.repeat(12)],
                  ].map(([label, value]) => (
                    <div key={label} className="flex justify-between gap-4 py-3">
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="truncate">{value}</dd>
                    </div>
                  ))}
                </dl>
                {formError && (
                  <div role="alert">
                    <Note title="Setup failed" tone="danger">
                      {formError}
                    </Note>
                  </div>
                )}
              </div>
            )}
          </div>
        </main>

        {/* ── Footer ─────────────────────────────────────────────────── */}
        <footer className="flex items-center justify-between border-t border-[var(--dashboard-border)] pt-5">
          {finished ? (
            <span className="text-xs text-muted-foreground">Self-hosted administrator setup</span>
          ) : step > 0 ? (
            <Button type="button" variant="ghost" onClick={() => go(step - 1)} disabled={submitting}>
              <ChevronLeft />
              Back
            </Button>
          ) : (
            <span className="text-xs text-muted-foreground">{server === 'loading' ? 'Checking server…' : 'Self-hosted administrator setup'}</span>
          )}

          {finished ? (
            <Button asChild>
              <Link to="/chat">
                Open Phoson
                <ChevronRight />
              </Link>
            </Button>
          ) : step < STEPS.length - 1 ? (
            <Button type="submit" disabled={server !== 'ready'}>
              {server === 'loading' && <Loader2 className="animate-spin" />}
              Continue
              <ChevronRight />
            </Button>
          ) : (
            <Button type="submit" disabled={submitting}>
              {submitting && <Loader2 className="animate-spin" />}
              {submitting ? 'Creating account…' : 'Create administrator'}
            </Button>
          )}
        </footer>
      </form>
    </div>
  )
}
