import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ChatGPTDeviceFlow } from './ChatGPTDeviceFlow'

type Reply = { status: number; body: unknown }

const START = { authorization_id: 3, user_code: 'ABCD-EFGH', verification_uri: 'https://auth.openai.com/codex/device', expires_in: 900, interval: 5 }
const pending = { status: 200, body: { status: 'pending', provider_connection_id: null } }
const complete = { status: 200, body: { status: 'complete', provider_connection_id: 12 } }
const expired = { status: 200, body: { status: 'expired', provider_connection_id: null } }

/** Start and poll replies in order (the last one repeats); records every call. */
function mockServer(start: Reply | Reply[], polls: Reply[] = [pending]) {
  const starts = Array.isArray(start) ? start : [start]
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    const queue = path.endsWith('/device/start') ? starts : path.includes('/device/poll/3') ? polls : null
    if (!queue) throw new Error(`Unexpected request: ${init?.method} ${path}`)
    const reply = queue.length > 1 ? queue.shift()! : queue[0]
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return {
    fetchMock,
    polls: () => fetchMock.mock.calls.filter(([input]) => String(input).includes('/device/poll/')).length,
  }
}

// Testing Library's findBy* waits on real timers, which never fire under fake ones:
// advance the fake clock (0 flushes pending promises) and query synchronously instead.
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))

async function begin(name?: string) {
  if (name !== undefined) fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } })
  fireEvent.click(screen.getByRole('button', { name: 'Get a sign-in code' }))
  await advance(0)
  expect(screen.getByText('ABCD-EFGH')).toBeInTheDocument()
}

describe('ChatGPTDeviceFlow', () => {
  beforeEach(() => {
    vi.unstubAllGlobals()
    vi.useFakeTimers({ shouldAdvanceTime: false })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shows the code and the OpenAI link, then connects when authorized', async () => {
    const onConnected = vi.fn()
    const server = mockServer({ status: 201, body: START }, [pending, complete])
    render(<ChatGPTDeviceFlow onConnected={onConnected} />)
    await begin('Mi ChatGPT')

    expect(JSON.parse(server.fetchMock.mock.calls[0][1]!.body as string)).toEqual({ name: 'Mi ChatGPT' })
    const link = screen.getByRole('link', { name: /open openai sign-in/i })
    expect(link).toHaveAttribute('href', 'https://auth.openai.com/codex/device')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByRole('status')).toHaveTextContent('code expires in 15:00')

    await advance(5000)
    expect(server.polls()).toBe(1)
    await advance(5000)
    expect(onConnected).toHaveBeenCalledWith(12)
    expect(screen.getByRole('status')).toHaveTextContent('ChatGPT connected.')
    // Polling stops once the flow is complete.
    await advance(30_000)
    expect(server.polls()).toBe(2)
  })

  it('never polls faster than the interval and slows down after a 429', async () => {
    const server = mockServer({ status: 201, body: START }, [{ status: 429, body: { detail: 'Device authorization polling interval has not elapsed' } }, pending])
    render(<ChatGPTDeviceFlow onConnected={() => {}} />)
    await begin()
    await advance(4999)
    expect(server.polls()).toBe(0)
    await advance(1)
    expect(server.polls()).toBe(1)
    // After the 429 the next poll waits interval + 5 s.
    await advance(9999)
    expect(server.polls()).toBe(1)
    await advance(1)
    expect(server.polls()).toBe(2)
  })

  it('offers a new code when the authorization expires', async () => {
    const server = mockServer({ status: 201, body: START }, [expired])
    render(<ChatGPTDeviceFlow onConnected={() => {}} />)
    await begin()
    await advance(5000)
    expect(screen.getByRole('alert')).toHaveTextContent('The code expired before it was authorized.')
    await advance(30_000)
    expect(server.polls()).toBe(1)
    fireEvent.click(screen.getByRole('button', { name: /get a new code/i }))
    await advance(0)
    expect(screen.getByText('ABCD-EFGH')).toBeInTheDocument()
  })

  it('expires on its own when the code runs out without polling past it', async () => {
    const server = mockServer({ status: 201, body: { ...START, expires_in: 8 } }, [pending])
    render(<ChatGPTDeviceFlow onConnected={() => {}} />)
    await begin()
    await advance(5000)
    expect(server.polls()).toBe(1)
    await advance(5000)
    expect(screen.getByRole('alert')).toHaveTextContent('The code expired')
    expect(server.polls()).toBe(1)
  })

  it('stops polling when closed', async () => {
    const server = mockServer({ status: 201, body: START }, [pending])
    const { unmount } = render(<ChatGPTDeviceFlow onConnected={() => {}} />)
    await begin()
    await advance(5000)
    unmount()
    await advance(60_000)
    expect(server.polls()).toBe(1)
  })

  it('explains server configuration problems when starting', async () => {
    mockServer({ status: 503, body: { detail: 'Credential encryption is not configured' } })
    render(<ChatGPTDeviceFlow onConnected={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Get a sign-in code' }))
    await advance(0)
    expect(screen.getByRole('alert')).toHaveTextContent(/PHOSON_CREDENTIAL_KEY/)
  })

  it('gives up after repeated connection failures while waiting', async () => {
    mockServer({ status: 201, body: START }, [{ status: 502, body: { detail: 'ChatGPT device polling failed' } }])
    render(<ChatGPTDeviceFlow onConnected={() => {}} />)
    await begin()
    await advance(15_000)
    expect(screen.getByRole('alert')).toHaveTextContent(/lost contact/i)
  })
})
