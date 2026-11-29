import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

import OnboardingPage from './OnboardingPage'
import { StaticSession } from '@/test/render'

const CODE = 'c'.repeat(64)

type Reply = { status: number; body: unknown } | Error

/** Stubs fetch with one queued reply per request, recording each call. */
function mockFetch(...replies: Reply[]) {
  const fetchMock = vi.fn(async () => {
    const reply = replies.shift()
    if (!reply) throw new Error('Unexpected request')
    if (reply instanceof Error) throw reply
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const markSetupCompleted = vi.fn()

/** The route gate renders onboarding only while setup is pending, so no status request happens here. */
function renderPage() {
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <StaticSession value={{ setupCompleted: false, user: null, markSetupCompleted }}>
        <OnboardingPage />
      </StaticSession>
    </MemoryRouter>,
  )
}

const continueButton = () => screen.getByRole('button', { name: /continue/i })
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

function reachAccountStep() {
  fireEvent.click(continueButton())
  type('Setup code', CODE)
  fireEvent.click(continueButton())
  expect(screen.getByRole('heading', { name: 'Administrator account' })).toBeInTheDocument()
}

function fillAccount() {
  type('Display name', 'Alex')
  type('Email address', 'alex@example.com')
  type('Password', 'correct-horse-battery')
  type('Confirm password', 'correct-horse-battery')
}

describe('onboarding', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    markSetupCompleted.mockClear()
  })
  afterEach(() => vi.unstubAllGlobals())

  it('offers a development-only skip to the app preview', () => {
    renderPage()
    expect(screen.getByRole('link', { name: 'Skip to the app preview' })).toHaveAttribute('href', '/chat')
  })

  it('validates each step on the client before moving on', () => {
    renderPage()
    fireEvent.click(continueButton())
    type('Setup code', 'too-short')
    fireEvent.click(continueButton())
    expect(screen.getByText(/paste the full setup code/i)).toBeInTheDocument()
    expect(screen.getByLabelText('Setup code')).toHaveAttribute('aria-invalid', 'true')

    type('Setup code', CODE)
    fireEvent.click(continueButton())
    type('Password', 'short')
    type('Confirm password', 'different')
    type('Phone (optional)', 'call me')
    fireEvent.click(continueButton())
    expect(screen.getByText('Enter a display name.')).toBeInTheDocument()
    expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument()
    expect(screen.getByText(/digits and/i)).toBeInTheDocument()
    expect(screen.getByText('Use at least 12 characters.')).toBeInTheDocument()
    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /back/i }))
    expect(screen.getByLabelText('Setup code')).toHaveValue(CODE)
  })

  it('creates the administrator and never shows the password back', async () => {
    const fetchMock = mockFetch({
      status: 201,
      body: { id: 1, display_name: 'Alex', email: 'alex@example.com', phone: null, is_admin: true },
    })
    renderPage()
    reachAccountStep()
    fillAccount()
    type('Email address', '  alex@example.com ')
    fireEvent.click(continueButton())

    expect(screen.getByRole('heading', { name: 'Review and create' })).toBeInTheDocument()
    expect(screen.queryByText('correct-horse-battery')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create administrator' }))

    expect(await screen.findByRole('heading', { name: 'Your instance is ready' })).toBeInTheDocument()
    expect(markSetupCompleted).toHaveBeenCalledOnce()
    expect(screen.getByRole('link', { name: /continue to sign in/i })).toHaveAttribute('href', '/login')
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/setup/complete')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body as string)).toEqual({
      code: CODE,
      display_name: 'Alex',
      email: 'alex@example.com',
      password: 'correct-horse-battery',
      phone: null,
    })
  })

  it('sends people back to the code step when the server rejects the code', async () => {
    mockFetch({ status: 400, body: { detail: 'Invalid or expired setup code' } })
    renderPage()
    reachAccountStep()
    fillAccount()
    fireEvent.click(continueButton())
    fireEvent.click(screen.getByRole('button', { name: 'Create administrator' }))

    expect(await screen.findByText(/Invalid or expired setup code\. Generate a new code/)).toBeInTheDocument()
    expect(screen.getByLabelText('Setup code')).toHaveAttribute('aria-invalid', 'true')
  })

  it('maps server validation errors to their fields', async () => {
    mockFetch({
      status: 422,
      body: { detail: [{ type: 'value_error', loc: ['body', 'email'], msg: 'Value error, email must be a valid email address' }] },
    })
    renderPage()
    reachAccountStep()
    fillAccount()
    fireEvent.click(continueButton())
    fireEvent.click(screen.getByRole('button', { name: 'Create administrator' }))

    expect(await screen.findByText('email must be a valid email address')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Administrator account' })).toBeInTheDocument()
  })

  it('keeps people on the review step when the server is unreachable', async () => {
    mockFetch(new TypeError('Failed to fetch'))
    renderPage()
    reachAccountStep()
    fillAccount()
    fireEvent.click(continueButton())
    fireEvent.click(screen.getByRole('button', { name: 'Create administrator' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server')
    expect(screen.getByRole('heading', { name: 'Review and create' })).toBeInTheDocument()
  })
})
