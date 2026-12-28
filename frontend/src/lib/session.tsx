import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

import { clearToken, getAvatar, getSession, getSetupStatus, logout, onUnauthorized, sessionExpiresAt, type SessionUser } from '@/lib/api'
import { forgetServerIcons } from '@/lib/mcp-icons'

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
  /**
   * Ends the session and leaves the development preview. `revoke: false` skips the
   * server call when it already ended the session (e.g. after a password change);
   * `reason` is shown on the sign-in screen.
   */
  signOut: (options?: { revoke?: boolean; reason?: string }) => Promise<void>
  /** Why the last session ended, for the sign-in screen. */
  signOutReason: string | null
  /** Merges fields saved elsewhere (profile edits) into the signed-in user. */
  updateUser: (changes: Partial<SessionUser>) => void
  /** Object URL of the profile photo, or null when there is none. */
  avatarUrl: string | null
  reloadAvatar: () => Promise<void>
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
  const [signOutReason, setSignOutReason] = useState<string | null>(null)
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null)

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

  const signOut = useCallback(async ({ revoke = true, reason }: { revoke?: boolean; reason?: string } = {}) => {
    if (revoke) await logout()
    else clearToken()
    try {
      sessionStorage.removeItem(PREVIEW_KEY)
    } catch {
      // Storage can be unavailable; the in-memory flag below is what matters.
    }
    setPreview(false)
    setSignOutReason(reason ?? null)
    setUser(null)
  }, [])

  const signedIn = useCallback((next: SessionUser) => {
    setSignOutReason(null)
    setUser(next)
  }, [])

  const updateUser = useCallback((changes: Partial<SessionUser>) => setUser(current => (current ? { ...current, ...changes } : current)), [])

  // Sessions last 12 hours; return to sign-in when the token expires.
  useEffect(() => {
    const expiresAt = user ? sessionExpiresAt() : null
    if (!expiresAt) return
    const timer = window.setTimeout(
      () => void signOut({ revoke: false, reason: 'Your session expired. Sign in again to continue.' }),
      Math.min(Math.max(Date.parse(expiresAt) - Date.now(), 0), 2 ** 31 - 1),
    )
    return () => window.clearTimeout(timer)
  }, [user, signOut])

  // The server can end a session at any time (revoked elsewhere, password changed in another tab).
  useEffect(
    () =>
      onUnauthorized(() => {
        setSignOutReason('Your session ended. Sign in again to continue.')
        setUser(null)
      }),
    [],
  )

  const reloadAvatar = useCallback(async () => {
    let next: string | null = null
    try {
      const blob = await getAvatar()
      if (blob && typeof URL.createObjectURL === 'function') next = URL.createObjectURL(blob)
    } catch {
      // A missing photo falls back to initials; nothing to report.
    }
    setAvatarUrl(previous => {
      if (previous) URL.revokeObjectURL(previous)
      return next
    })
  }, [])

  // Load the photo once per signed-in user; drop it on sign-out.
  const userId = user?.id
  useEffect(() => {
    if (userId === undefined) {
      forgetServerIcons()
      setAvatarUrl(previous => {
        if (previous) URL.revokeObjectURL(previous)
        return null
      })
      return
    }
    void reloadAvatar()
  }, [userId, reloadAvatar])

  const value = useMemo<SessionValue>(
    () => ({
      server,
      setupCompleted,
      setupJustCompleted,
      user,
      preview,
      recheck,
      markSetupCompleted,
      signedIn,
      enterPreview,
      signOut,
      signOutReason,
      updateUser,
      avatarUrl,
      reloadAvatar,
    }),
    [server, setupCompleted, setupJustCompleted, user, preview, recheck, markSetupCompleted, signedIn, enterPreview, signOut, signOutReason, updateUser, avatarUrl, reloadAvatar],
  )
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>
}

export function useSession() {
  const value = useContext(SessionContext)
  if (!value) throw new Error('useSession must be used inside SessionProvider')
  return value
}

