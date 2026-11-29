import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

import { getSession, getSetupStatus, type SessionUser } from '@/lib/api'

/*
 * What the app knows about the server before showing any screen:
 * whether initial setup is done and whether someone is signed in.
 */

export type ServerState = 'loading' | 'unreachable' | 'ready'

export type SessionValue = {
  server: ServerState
  /** True once an administrator exists. */
  setupCompleted: boolean
  /** Set when setup finished in this tab, so onboarding can show its final screen. */
  setupJustCompleted: boolean
  user: SessionUser | null
  /** Development-only bypass that opens the sample-data screens without signing in. */
  preview: boolean
  recheck: () => void
  markSetupCompleted: () => void
  signedIn: (user: SessionUser) => void
  enterPreview: () => void
}

const PREVIEW_KEY = 'phoson.preview'
// Vite replaces this at build time, so production bundles never allow the bypass.
export const PREVIEW_ALLOWED = import.meta.env.DEV

function readPreview() {
  if (!PREVIEW_ALLOWED) return false
  try {
    return sessionStorage.getItem(PREVIEW_KEY) === '1'
  } catch {
    return false
  }
}

export const SessionContext = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [server, setServer] = useState<ServerState>('loading')
  const [setupCompleted, setSetupCompleted] = useState(false)
  const [setupJustCompleted, setSetupJustCompleted] = useState(false)
  const [user, setUser] = useState<SessionUser | null>(null)
  const [preview, setPreview] = useState(readPreview)

  const recheck = useCallback(() => {
    let cancelled = false
    setServer('loading')
    ;(async () => {
      try {
        const { completed } = await getSetupStatus()
        // Only an existing administrator can have a session.
        const current = completed ? await getSession() : null
        if (cancelled) return
        setSetupCompleted(completed)
        setUser(current)
        setServer('ready')
      } catch {
        if (!cancelled) setServer('unreachable')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(recheck, [recheck])

  const markSetupCompleted = useCallback(() => {
    setSetupCompleted(true)
    setSetupJustCompleted(true)
  }, [])

  const enterPreview = useCallback(() => {
    if (!PREVIEW_ALLOWED) return
    try {
      sessionStorage.setItem(PREVIEW_KEY, '1')
    } catch {
      // Storage can be unavailable; the bypass then lasts for this page load only.
    }
    setPreview(true)
  }, [])

  const value = useMemo<SessionValue>(
    () => ({ server, setupCompleted, setupJustCompleted, user, preview, recheck, markSetupCompleted, signedIn: setUser, enterPreview }),
    [server, setupCompleted, setupJustCompleted, user, preview, recheck, markSetupCompleted, enterPreview],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession() {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession must be used inside SessionProvider')
  return value
}

