import { fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from '@/App'
import { redirectFor } from '@/features/auth/gate'
import { renderApp } from '@/test/render'

type Reply = { status: number; body: unknown } | Error

/** Answers each request by path; unknown paths fail the test. */
function mockServer(routes: Record<string, Reply | Reply[]>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const path = String(input)
    const entry = routes[path]
    const reply = Array.isArray(entry) ? entry.shift() : entry
    if (!reply) throw new Error(`Unexpected request to ${path}`)
    if (reply instanceof Error) throw reply
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const pending = { status: 200, body: { completed: false } }
const completed = { status: 200, body: { completed: true } }
const unauthorized = { status: 401, body: { detail: 'Invalid or expired session' } }
const ALEX = { id: 1, display_name: 'Alex', email: 'alex@example.com', is_admin: true }
const me = { status: 200, body: ALEX }
const noAvatar = { status: 404, body: { detail: 'Avatar not found' } }
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString()
const loginOk = { status: 200, body: { access_token: 'token-123', token_type: 'bearer', expires_at: inHours(12), user: ALEX } }

/** A session saved by an earlier sign-in. */
const storeSession = (token = 'token-123', expiresAt = inHours(12)) =>
  localStorage.setItem('phoson.session', JSON.stringify({ token, expiresAt }))

const authHeader = (init: unknown) => ((init as RequestInit).headers as Record<string, string>).Authorization

describe('redirectFor', () => {
  const base = { setupCompleted: true, setupJustCompleted: false, user: null, preview: false }
  const user = { id: 1, display_name: 'Alex', email: 'alex@example.com', is_admin: true }

  it('sends everything to onboarding until setup is done', () => {
    const state = { ...base, setupCompleted: false }
    expect(redirectFor('app', state)).toBe('/onboarding')
    expect(redirectFor('login', state)).toBe('/onboarding')
    expect(redirectFor('onboarding', state)).toBeNull()
  })

  it('requires sign-in after setup, and keeps signed-in people out of login and onboarding', () => {
    expect(redirectFor('app', base)).toBe('/login')
    expect(redirectFor('onboarding', base)).toBe('/login')
    expect(redirectFor('login', base)).toBeNull()
    expect(redirectFor('app', { ...base, user })).toBeNull()
    expect(redirectFor('login', { ...base, user })).toBe('/chat')
    expect(redirectFor('onboarding', { ...base, user })).toBe('/chat')
  })

  it('keeps onboarding open right after setup finishes in this tab', () => {
    expect(redirectFor('onboarding', { ...base, setupJustCompleted: true })).toBeNull()
  })

  it('lets the development preview into the app without a session', () => {
    expect(redirectFor('app', { ...base, setupCompleted: false, preview: true })).toBeNull()
  })
})

describe('app start-up', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    sessionStorage.clear()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('checks setup status first and opens onboarding when setup is pending', async () => {
    const fetchMock = mockServer({ '/api/setup/status': pending })
    renderApp('/chat', <App />, 'live')
    expect(screen.getByRole('status')).toHaveTextContent('Connecting to Phoson')
    expect(await screen.findByRole('heading', { name: 'Welcome to Phoson' })).toBeInTheDocument()
    // No session lookup before an administrator exists.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('asks for sign-in when setup is done and there is no stored session', async () => {
    const fetchMock = mockServer({ '/api/setup/status': completed })
    renderApp('/tasks', <App />, 'live')
    expect(await screen.findByRole('heading', { name: 'Sign in to Phoson' })).toBeInTheDocument()
    // Without a token there is nothing to check against /auth/me.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('opens the requested screen when the stored session is valid', async () => {
    storeSession()
    const fetchMock = mockServer({ '/api/setup/status': completed, '/api/auth/me': me, '/api/users/me/avatar': noAvatar })
    renderApp('/tasks', <App />, 'live')
    expect(await screen.findByRole('heading', { name: 'Tasks', level: 1 })).toBeInTheDocument()
    expect(authHeader(fetchMock.mock.calls[1][1])).toBe('Bearer token-123')
    expect(screen.getByText('alex@example.com')).toBeInTheDocument()
  })

  it('drops a token the server rejects and asks for sign-in', async () => {
    storeSession('revoked')
    mockServer({ '/api/setup/status': completed, '/api/auth/me': unauthorized })
    renderApp('/tasks', <App />, 'live')
    expect(await screen.findByRole('heading', { name: 'Sign in to Phoson' })).toBeInTheDocument()
    expect(localStorage.getItem('phoson.session')).toBeNull()
  })

  it('ignores an expired token without asking the server', async () => {
    storeSession('old', inHours(-1))
    const fetchMock = mockServer({ '/api/setup/status': completed })
    renderApp('/tasks', <App />, 'live')
    expect(await screen.findByRole('heading', { name: 'Sign in to Phoson' })).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('sends signed-in people away from onboarding', async () => {
    storeSession()
    mockServer({ '/api/setup/status': completed, '/api/auth/me': me, '/api/users/me/avatar': noAvatar })
    renderApp('/onboarding', <App />, 'live')
    expect(await screen.findByRole('heading', { name: 'What should your agents work on?' })).toBeInTheDocument()
  })

  it('explains an unreachable server and retries', async () => {
    mockServer({ '/api/setup/status': [new TypeError('Failed to fetch'), pending] })
    renderApp('/chat', <App />, 'live')
    expect(await screen.findByRole('heading', { name: 'Cannot reach the server' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByRole('heading', { name: 'Welcome to Phoson' })).toBeInTheDocument()
  })

  it('signs in, stores the token, and returns to the screen that was requested', async () => {
    const fetchMock = mockServer({ '/api/setup/status': completed, '/api/auth/login': loginOk, '/api/users/me/avatar': noAvatar })
    renderApp('/tasks', <App />, 'live')
    fireEvent.change(await screen.findByLabelText('Email address'), { target: { value: ' alex@example.com ' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct-horse-battery' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('heading', { name: 'Tasks', level: 1 })).toBeInTheDocument()
    const init = fetchMock.mock.calls[1][1] as RequestInit
    expect(JSON.parse(init.body as string)).toEqual({ email: 'alex@example.com', password: 'correct-horse-battery' })
    expect(JSON.parse(localStorage.getItem('phoson.session')!).token).toBe('token-123')
  })

  it('shows a generic message for wrong credentials', async () => {
    mockServer({ '/api/setup/status': completed, '/api/auth/login': { status: 401, body: { detail: 'Invalid email or password' } } })
    renderApp('/login', <App />, 'live')
    fireEvent.change(await screen.findByLabelText('Email address'), { target: { value: 'alex@example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong-password' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Incorrect email or password.')
    expect(localStorage.getItem('phoson.session')).toBeNull()
  })

  it('signs out by revoking the token and returning to sign-in', async () => {
    storeSession()
    const fetchMock = mockServer({
      '/api/setup/status': completed,
      '/api/auth/me': me,
      '/api/users/me/avatar': noAvatar,
      '/api/auth/logout': { status: 204, body: null },
    })
    renderApp('/chat', <App />, 'live')
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('heading', { name: 'Sign in to Phoson' })).toBeInTheDocument()
    const logoutCall = fetchMock.mock.calls.find(([input]) => String(input) === '/api/auth/logout')
    expect(authHeader(logoutCall?.[1])).toBe('Bearer token-123')
    expect(localStorage.getItem('phoson.session')).toBeNull()
  })

  it('opens the development preview from the sign-in screen', async () => {
    mockServer({ '/api/setup/status': completed })
    renderApp('/login', <App />, 'live')
    fireEvent.click(await screen.findByRole('button', { name: /open the preview without signing in/i }))
    expect(await screen.findByRole('heading', { name: 'What should your agents work on?' })).toBeInTheDocument()
    expect(sessionStorage.getItem('phoson.preview')).toBe('1')
  })
})
