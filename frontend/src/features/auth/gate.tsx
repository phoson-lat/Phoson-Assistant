import type { ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { CircleAlert, RotateCw } from 'lucide-react'

import { PhosonLogo } from '@/components/phoson-logo'
import { Button } from '@/components/ui/button'
import { useSession, type SessionValue } from '@/lib/session'

export type Area = 'onboarding' | 'login' | 'app'

type RoutingState = Pick<SessionValue, 'setupCompleted' | 'setupJustCompleted' | 'user' | 'preview'>

/**
 * Where a visitor of `area` must go instead, or null to stay.
 * Setup comes first, then sign-in, then the app.
 */
export function redirectFor(area: Area, state: RoutingState): string | null {
  if (area === 'app' && state.preview) return null
  if (!state.setupCompleted) return area === 'onboarding' ? null : '/onboarding'
  // Let onboarding show its final screen when setup finished in this tab.
  if (area === 'onboarding') return state.setupJustCompleted ? null : state.user ? '/chat' : '/login'
  if (!state.user) return area === 'login' ? null : '/login'
  return area === 'login' ? '/chat' : null
}

function FullScreen({ children }: { children: ReactNode }) {
  return <main className="dashboard-shell-overlay flex min-h-full items-center justify-center p-6">{children}</main>
}

export function Splash() {
  return (
    <FullScreen>
      <div role="status" className="flex flex-col items-center gap-4 text-sm text-muted-foreground">
        <PhosonLogo size={48} animated showText={false} />
        <span className="phoson-text-in">Connecting to Phoson…</span>
      </div>
    </FullScreen>
  )
}

export function ServerUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <FullScreen>
      <section aria-labelledby="unavailable-title" className="phoson-text-in w-full max-w-sm space-y-5 text-center">
        <CircleAlert className="mx-auto size-8 text-danger" />
        <div className="space-y-2">
          <h1 id="unavailable-title" className="text-xl font-semibold tracking-tight">
            Cannot reach the server
          </h1>
          <p className="text-sm text-muted-foreground">Phoson needs its server to continue. Check that it is running, then try again.</p>
        </div>
        <Button variant="outline" onClick={onRetry}>
          <RotateCw />
          Try again
        </Button>
      </section>
    </FullScreen>
  )
}

/** Renders `children` only when the session allows `area`; otherwise waits, explains, or redirects. */
export function Gate({ area, children }: { area: Area; children: ReactNode }) {
  const session = useSession()
  const location = useLocation()

  if (session.server === 'loading') return <Splash />
  if (session.server === 'unreachable') return <ServerUnavailable onRetry={session.recheck} />

  const to = redirectFor(area, session)
  if (!to) return <>{children}</>

  if (area === 'app' && to === '/login') {
    // Come back to the requested screen after signing in.
    return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  }
  if (area === 'login' && to === '/chat') {
    const from = (location.state as { from?: string } | null)?.from
    return <Navigate to={from && from.startsWith('/') ? from : '/chat'} replace />
  }
  return <Navigate to={to} replace />
}
