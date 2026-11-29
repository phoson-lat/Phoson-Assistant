import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Check, ChevronLeft, ChevronRight, ShieldAlert, X } from 'lucide-react'

import { PhosonLogo } from '@/components/phoson-logo'
import { ThemeToggle } from '@/components/theme-toggle'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

// Layout and motion follow Phoson-Desktop's features/onboarding.tsx.
const STEPS = ['Welcome', 'Administrator', 'Review'] as const
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ANIM = 'phoson-text-in'
const at = (ms: number) => ({ animationDelay: `${ms}ms` })

const features = [
  { title: 'Self-hosted', body: 'Runs on your own infrastructure behind a single TLS port.' },
  { title: 'One administrator', body: 'Start with a single owner profile for this instance.' },
  { title: 'Agent workspace', body: 'Build and manage AI agents from one place.' },
]

function Note({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-[var(--radius)] border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] p-3.5">
      <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
      <div className="text-[0.8125rem]">
        <p className="font-medium">{title}</p>
        <p className="mt-0.5 text-muted-foreground">{children}</p>
      </div>
    </div>
  )
}

export default function OnboardingPage() {
  const [step, setStep] = useState(0)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')

  const nameInvalid = name.trim().length < 2
  const emailInvalid = !EMAIL_PATTERN.test(email.trim())

  function next() {
    if (step === 1) {
      if (nameInvalid) return setError('Enter a name with at least 2 characters.')
      if (emailInvalid) return setError('Enter a valid email address.')
    }
    setError('')
    setStep(step + 1)
  }

  function back() {
    setError('')
    setStep(step - 1)
  }

  return (
    <div className="dashboard-shell-overlay min-h-full overflow-y-auto">
      <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col px-6 py-6 sm:px-10 lg:px-14">
        {/* ── Header ─────────────────────────────────────────────────── */}
        <header className="phoson-text-in flex items-center gap-3">
          <PhosonLogo size={22} showText={false} />
          <div className="flex-1 text-xs text-muted-foreground">
            Step {step + 1} of {STEPS.length}
            <span className="mx-2 opacity-40">/</span>
            <span className="text-foreground">{STEPS[step]}</span>
          </div>
          <div className="flex gap-1.5" aria-hidden>
            {STEPS.map((label, i) => (
              <span
                key={label}
                className={cn(
                  'h-1.5 rounded-full transition-all duration-300',
                  i <= step ? 'w-6 bg-violet' : 'w-4 bg-[var(--dashboard-border)]',
                  i === step && 'phoson-dot-fill',
                )}
              />
            ))}
          </div>
          <ThemeToggle />
          <Link
            to="/agents"
            title="Continue to agent preview"
            aria-label="Continue to agent preview"
            className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors dashboard-hover hover:text-foreground"
          >
            <X className="size-4" />
          </Link>
        </header>

        {/* ── Content (key={step} replays the entrance animations) ─────── */}
        <main className={cn('flex flex-1 py-10', step === 0 ? 'items-center' : 'items-start')}>
          <div key={step} className="w-full">
            {step === 0 && (
              <div className="grid items-center gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div className="space-y-6">
                  <PhosonLogo size={96} animated showText={false} className="phoson-pop" />
                  <h1 id="onboarding-title" className={cn(ANIM, 'text-4xl font-semibold leading-tight tracking-tight sm:text-5xl')} style={at(80)}>
                    Welcome to Phoson
                  </h1>
                  <p className={cn(ANIM, 'max-w-lg text-base text-muted-foreground')} style={at(180)}>
                    Set up a single administrator profile for this self-hosted instance, then continue to the agent preview.
                  </p>
                  <div className={ANIM} style={at(240)}>
                    <Note title="Preview only">
                      Setup is not connected to a backend. No credentials are saved, and this does not secure your instance.
                    </Note>
                  </div>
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

            {step === 1 && (
              <div className="max-w-xl space-y-8">
                <div className="space-y-2">
                  <h1 id="onboarding-title" className={cn(ANIM, 'text-3xl font-semibold tracking-tight')} style={at(60)}>
                    Administrator profile
                  </h1>
                  <p className={cn(ANIM, 'text-sm text-muted-foreground')} style={at(140)}>
                    Enter a display name and contact email for the initial administrator.
                  </p>
                </div>
                <div className={cn(ANIM, 'space-y-4')} style={at(220)}>
                  <div className="space-y-1.5">
                    <label htmlFor="admin-name" className="text-xs text-muted-foreground">
                      Name
                    </label>
                    <Input
                      id="admin-name"
                      autoComplete="off"
                      value={name}
                      onChange={e => setName(e.target.value)}
                      aria-invalid={Boolean(error && nameInvalid)}
                      placeholder="Your name"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="admin-email" className="text-xs text-muted-foreground">
                      Email address
                    </label>
                    <Input
                      id="admin-email"
                      type="email"
                      autoComplete="off"
                      value={email}
                      onChange={e => setEmail(e.target.value)}
                      aria-invalid={Boolean(error && emailInvalid)}
                      placeholder="you@example.com"
                    />
                  </div>
                  {error && (
                    <p role="alert" className="text-xs text-danger">
                      {error}
                    </p>
                  )}
                </div>
                <div className={ANIM} style={at(300)}>
                  <Note title="Do not enter passwords or secrets">
                    Secure account creation is not available yet. These details remain in this page only.
                  </Note>
                </div>
              </div>
            )}

            {step === 2 && (
              <div className="max-w-xl space-y-8">
                <div className="space-y-2">
                  <h1 id="onboarding-title" className={cn(ANIM, 'text-3xl font-semibold tracking-tight')} style={at(60)}>
                    Review your profile
                  </h1>
                  <p className={cn(ANIM, 'text-sm text-muted-foreground')} style={at(140)}>
                    This preview does not submit or persist any information.
                  </p>
                </div>
                <dl className={cn(ANIM, 'divide-y divide-[var(--phoson-hairline)] border-y border-[var(--phoson-hairline)] text-sm')} style={at(220)}>
                  <div className="flex justify-between gap-4 py-3">
                    <dt className="text-muted-foreground">Administrator</dt>
                    <dd className="truncate">{name}</dd>
                  </div>
                  <div className="flex justify-between gap-4 py-3">
                    <dt className="text-muted-foreground">Contact email</dt>
                    <dd className="truncate">{email}</dd>
                  </div>
                </dl>
                <div className={ANIM} style={at(300)}>
                  <Note title="Setup is not complete">
                    No account has been created and authentication is not configured. Return to the agent preview at any time.
                  </Note>
                </div>
              </div>
            )}
          </div>
        </main>

        {/* ── Footer ─────────────────────────────────────────────────── */}
        <footer className="flex items-center justify-between border-t border-[var(--dashboard-border)] pt-5">
          {step > 0 ? (
            <Button variant="ghost" onClick={back}>
              <ChevronLeft />
              Back
            </Button>
          ) : (
            <span className="text-xs text-muted-foreground">Self-hosted administrator onboarding preview</span>
          )}
          {step < STEPS.length - 1 ? (
            <Button onClick={next}>
              Continue
              <ChevronRight />
            </Button>
          ) : (
            <Button asChild>
              <Link to="/agents">
                Open agent preview
                <ChevronRight />
              </Link>
            </Button>
          )}
        </footer>
      </div>
    </div>
  )
}
