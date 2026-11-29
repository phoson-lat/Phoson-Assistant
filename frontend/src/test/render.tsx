import { render } from '@testing-library/react'
import { ThemeProvider } from 'next-themes'
import type { ReactElement, ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { SessionContext, SessionProvider, type SessionValue } from '@/lib/session'
import { ConversationsProvider } from '@/lib/conversations'
import { ThreadsProvider } from '@/lib/threads'

const noop = () => {}

/** The development preview: no signed-in user, sample data everywhere. */
export const PREVIEW: Partial<SessionValue> = { user: null, preview: true }

/** A signed-in administrator on a reachable, set-up server. */
export const SIGNED_IN: SessionValue = {
  server: 'ready',
  setupCompleted: true,
  setupJustCompleted: false,
  user: { id: 1, display_name: 'Administrator', email: 'admin@example.org', is_admin: true },
  preview: false,
  recheck: noop,
  markSetupCompleted: noop,
  signedIn: noop,
  enterPreview: noop,
  signOut: async () => {},
  signOutReason: null,
  updateUser: noop,
  avatarUrl: null,
  reloadAvatar: async () => {},
}

/** Provides a fixed session so screens render without network calls. */
export function StaticSession({ value = {}, children }: { value?: Partial<SessionValue>; children: ReactNode }) {
  return <SessionContext.Provider value={{ ...SIGNED_IN, ...value }}>{children}</SessionContext.Provider>
}

/** Render an element at a route, with the same providers as main.tsx. */
export function renderAt(path: string, routePattern: string, element: ReactElement, session: Partial<SessionValue> = {}) {
  return render(
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <StaticSession value={session}>
          <ConversationsProvider>
            <ThreadsProvider>
              <Routes>
                <Route path={routePattern} element={element} />
                <Route path="*" element={<p>Redirected</p>} />
              </Routes>
            </ThreadsProvider>
          </ConversationsProvider>
        </StaticSession>
      </MemoryRouter>
    </ThemeProvider>,
  )
}

/**
 * Render the whole app at a path. By default an administrator is signed in;
 * pass `session` to override fields, or 'live' to check the (mocked) server.
 */
export function renderApp(path: string, app: ReactElement, session: Partial<SessionValue> | 'live' = {}) {
  return render(
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        {session === 'live' ? <SessionProvider>{app}</SessionProvider> : <StaticSession value={session}>{app}</StaticSession>}
      </MemoryRouter>
    </ThemeProvider>,
  )
}
