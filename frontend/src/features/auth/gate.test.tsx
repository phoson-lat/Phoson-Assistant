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
const signedOut = { status: 401, body: { detail: 'Not authenticated' } }
const admin = { status: 200, body: { id: 1, display_name: 'Alex', email: 'alex@example.com' } }
const notFound = { status: 404, body: { detail: 'Not Found' } }

describe('redirectFor', () => {
  const base = { setupCompleted: true, setupJustCompleted: false, user: null, preview: false }
  const user = { id: 1, display_name: 'Alex', email: 'alex@example.com' }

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

  it('asks for sign-in when setup is done and there is no session', async () => {
    mockServer({ '/api/setup/status': completed, '/api/auth/session': signedOut })
    renderApp('/tasks', <App />, 'live')
    expect(await screen.findByRole('heading', { name: 'Sign in to Phoson' })).toBeInTheDocument()
  })

  it('opens the requested screen when a session exists', async () => {
    mockServer({ '/api/setup/status': completed, '/api/auth/session': admin })
    renderApp('/tasks', <App />, 'live')
    expect(await screen.findByRole('heading', { name: 'Tasks', level: 1 })).toBeInTheDocument()
  })

  it('sends signed-in people away from onboarding', async () => {
    mockServer({ '/api/setup/status': completed, '/api/auth/session': admin })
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

  it('signs in and returns to the screen that was requested', async () => {
    const fetchMock = mockServer({ '/api/setup/status': completed, '/api/auth/session': signedOut, '/api/auth/login': admin })
    renderApp('/tasks', <App />, 'live')
    fireEvent.change(await screen.findByLabelText('Email address'), { target: { value: 'alex@example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct-horse-battery' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('heading', { name: 'Tasks', level: 1 })).toBeInTheDocument()
    const init = fetchMock.mock.calls[2][1] as RequestInit
    expect(JSON.parse(init.body as string)).toEqual({ email: 'alex@example.com', password: 'correct-horse-battery' })
  })

  it('says when the server has no sign-in yet', async () => {
    mockServer({ '/api/setup/status': completed, '/api/auth/session': notFound, '/api/auth/login': notFound })
    renderApp('/login', <App />, 'live')
    fireEvent.change(await screen.findByLabelText('Email address'), { target: { value: 'alex@example.com' } })
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct-horse-battery' } })
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in is not available on this server yet.')
  })

  it('opens the development preview from the sign-in screen', async () => {
    mockServer({ '/api/setup/status': completed, '/api/auth/session': signedOut })
    renderApp('/login', <App />, 'live')
    fireEvent.click(await screen.findByRole('button', { name: /open the preview without signing in/i }))
    expect(await screen.findByRole('heading', { name: 'What should your agents work on?' })).toBeInTheDocument()
    expect(sessionStorage.getItem('phoson.preview')).toBe('1')
  })
})
