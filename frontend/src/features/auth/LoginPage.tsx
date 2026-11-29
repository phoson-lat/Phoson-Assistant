import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import { Loader2 } from 'lucide-react'

import { PhosonLogo } from '@/components/phoson-logo'
import { ThemeToggle } from '@/components/theme-toggle'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, login } from '@/lib/api'
import { PREVIEW_ALLOWED, useSession } from '@/lib/session'

function errorMessage(error: unknown) {
  if (!(error instanceof ApiError)) return 'Something went wrong. Try again.'
  if (error.status === 0) return error.message
  if (error.status === 401 || error.status === 422) return 'Incorrect email or password.'
  if (error.status === 429) return 'Too many attempts. Wait a moment and try again.'
  return error.message
}

export default function LoginPage() {
  const { signedIn, enterPreview, signOutReason } = useSession()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!email.trim() || !password) return setError('Enter your email and password.')
    setBusy(true)
    setError('')
    try {
      const { user } = await login(email.trim(), password)
      setPassword('')
      // The login gate now redirects to the screen that was requested before sign-in.
      signedIn(user)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  function openPreview() {
    enterPreview()
    navigate('/chat', { replace: true })
  }

  return (
    <div className="dashboard-shell-overlay flex min-h-full flex-col px-6 py-6">
      <header className="flex justify-end">
        <ThemeToggle />
      </header>
      <main className="flex flex-1 items-center justify-center py-10">
        <section aria-labelledby="login-title" className="phoson-text-in w-full max-w-sm">
          <PhosonLogo size={40} animated showText={false} className="phoson-pop" />
          <h1 id="login-title" className="mt-6 text-2xl font-semibold tracking-tight">
            Sign in to Phoson
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">Use the administrator account created during setup.</p>
          {signOutReason && (
            <p role="status" className="mt-4 rounded-[var(--radius)] border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] px-3 py-2 text-xs">
              {signOutReason}
            </p>
          )}

          <form noValidate onSubmit={onSubmit} className="mt-8 space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="login-email" className="text-xs text-muted-foreground">
                Email address
              </label>
              <Input id="login-email" type="email" autoComplete="username" autoFocus value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="login-password" className="text-xs text-muted-foreground">
                Password
              </label>
              <Input id="login-password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} />
            </div>
            {error && (
              <p role="alert" className="text-xs text-danger">
                {error}
              </p>
            )}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {busy ? 'Signing in…' : 'Sign in'}
            </Button>
          </form>

          {PREVIEW_ALLOWED && (
            <div className="mt-8 border-t border-[var(--phoson-hairline)] pt-4 text-center">
              <Button variant="ghost" size="sm" className="text-xs text-muted-foreground" onClick={openPreview}>
                Open the preview without signing in
              </Button>
              <p className="text-[0.7rem] text-muted-foreground">Development builds only.</p>
            </div>
          )}
        </section>
      </main>
    </div>
  )
}
