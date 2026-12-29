import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from '@/App'
import { renderApp } from '@/test/render'

type Reply = { status: number; body: unknown }

const at = '2026-11-29T15:00:00Z'
const AGENT = { provider_connection_id: 1, provider_connection_name: 'My OpenAI', provider: 'openai', model: 'gpt-4.1-mini' }

/** Answers by "METHOD path"; unlisted requests fail. Records every call. */
function mockServer(routes: Record<string, Reply>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`
    const reply = routes[key] ?? (key === 'GET /api/users/me/agent/model' ? { status: 200, body: AGENT } : undefined)
    if (!reply) throw new Error(`Unexpected request: ${key}`)
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const remember = (...entries: { id: number; title: string }[]) =>
  localStorage.setItem('phoson.conversations.1', JSON.stringify(entries.map(entry => ({ ...entry, createdAt: at, updatedAt: at }))))

const stored = () => (JSON.parse(localStorage.getItem('phoson.conversations.1') ?? '[]') as { id: number }[]).map(entry => entry.id)

const sidebar = () => screen.getByRole('navigation', { name: 'Conversations' })

const deleted = (fetchMock: ReturnType<typeof mockServer>, id: number) =>
  fetchMock.mock.calls.some(([input, init]) => init?.method === 'DELETE' && String(input) === `/api/conversations/${id}`)

describe('the conversation list', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => vi.unstubAllGlobals())

  it('shows what the server has, not only what this browser created', async () => {
    remember({ id: 3, title: 'Deleted elsewhere' })
    mockServer({
      'GET /api/conversations': { status: 200, body: [{ id: 9, title: 'From Telegram', created_at: at, updated_at: at, channel: 'telegram' }] },
    })
    renderApp('/chat', <App />)

    expect(await within(await screen.findByRole('navigation', { name: 'Conversations' })).findByText('From Telegram')).toBeInTheDocument()
    expect(within(sidebar()).queryByText('Deleted elsewhere')).not.toBeInTheDocument()
    expect(stored()).toEqual([9])
  })

  it('asks for a conversation too old to be listed', async () => {
    mockServer({
      'GET /api/conversations': { status: 200, body: [] },
      'GET /api/conversations/2': { status: 200, body: { id: 2, title: 'Old chat', created_at: at, updated_at: at, channel: 'telegram' } },
      'GET /api/conversations/2/messages': { status: 200, body: [{ id: 13, conversation_id: 2, role: 'assistant', content: 'Hi!', created_at: at }] },
    })
    renderApp('/chat/2', <App />)

    expect(await screen.findByText(/Reply in Telegram/)).toBeInTheDocument()
  })

  it('offers no way to write into a Telegram conversation', async () => {
    mockServer({
      'GET /api/conversations': { status: 200, body: [{ id: 9, title: 'From Telegram', created_at: at, updated_at: at, channel: 'telegram' }] },
      'GET /api/conversations/9/messages': { status: 200, body: [{ id: 12, conversation_id: 9, role: 'assistant', content: 'Hi!', created_at: at }] },
    })
    renderApp('/chat/9', <App />)

    expect(await screen.findByText(/Reply in Telegram/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument()
  })
})

describe('deleting conversations', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => vi.unstubAllGlobals())

  it('deletes from the sidebar after a second confirmation', async () => {
    remember({ id: 7, title: 'Plan my week' }, { id: 8, title: 'Trip ideas' })
    const fetchMock = mockServer({ 'DELETE /api/conversations/8': { status: 204, body: null } })
    renderApp('/chat', <App />)

    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Delete Trip ideas' }))
    // The first click only asks; "No" keeps it.
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Keep the conversation' }))
    expect(deleted(fetchMock, 8)).toBe(false)

    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Delete Trip ideas' }))
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Confirm deleting Trip ideas' }))
    await waitFor(() => expect(within(sidebar()).queryByText('Trip ideas')).not.toBeInTheDocument())
    expect(deleted(fetchMock, 8)).toBe(true)
    expect(stored()).toEqual([7])
  })

  it('returns to a new chat when the open conversation is deleted from its header', async () => {
    remember({ id: 7, title: 'Plan my week' })
    mockServer({
      'GET /api/conversations/7/messages': { status: 200, body: [{ id: 10, conversation_id: 7, role: 'assistant', content: 'Hi!', created_at: at }] },
      'DELETE /api/conversations/7': { status: 204, body: null },
    })
    renderApp('/chat/7', <App />)
    await screen.findByText('Hi!')

    const header = screen.getByRole('heading', { name: 'Plan my week', level: 1 }).closest('header')!
    fireEvent.click(within(header).getByRole('button', { name: 'Delete Plan my week' }))
    fireEvent.click(within(header).getByRole('button', { name: 'Delete' }))

    expect(await screen.findByRole('heading', { name: 'What should your agents work on?' })).toBeInTheDocument()
    expect(stored()).toEqual([])
  })

  it('keeps the conversation and explains why while a reply is still running', async () => {
    remember({ id: 7, title: 'Plan my week' })
    mockServer({ 'DELETE /api/conversations/7': { status: 409, body: { detail: 'Conversation has a pending response' } } })
    renderApp('/chat', <App />)
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Delete Plan my week' }))
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Confirm deleting Plan my week' }))
    expect(await within(sidebar()).findByRole('alert')).toHaveTextContent(/still replying/i)
    expect(within(sidebar()).getByText('Plan my week')).toBeInTheDocument()
    expect(stored()).toEqual([7])
  })

  it('forgets a conversation the server already deleted', async () => {
    remember({ id: 7, title: 'Plan my week' })
    mockServer({ 'DELETE /api/conversations/7': { status: 404, body: { detail: 'Conversation not found' } } })
    renderApp('/chat', <App />)
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Delete Plan my week' }))
    fireEvent.click(within(sidebar()).getByRole('button', { name: 'Confirm deleting Plan my week' }))
    await waitFor(() => expect(stored()).toEqual([]))
    expect(within(sidebar()).getByText('No conversations yet.')).toBeInTheDocument()
  })

  it('disables deleting from the header while the agent is replying', async () => {
    remember({ id: 7, title: 'Plan my week' })
    mockServer({
      'GET /api/conversations/7/messages': { status: 200, body: [{ id: 11, conversation_id: 7, role: 'user', content: 'Hello', created_at: at }] },
      'GET /api/conversations/7/messages/11/task': { status: 200, body: { id: 5, status: 'queued', attempts: 0 } },
      'GET /api/worker-tasks/5/events': { status: 200, body: null },
    })
    // Keep the reply pending with a stream that never ends.
    const fetchMock = vi.mocked(fetch)
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) =>
      String(input) === '/api/worker-tasks/5/events' ? new Response(new ReadableStream({ start() {} }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }) : original(input, init),
    )
    renderApp('/chat/7', <App />)
    const header = (await screen.findByRole('heading', { name: 'Plan my week', level: 1 })).closest('header')!
    await waitFor(() => expect(within(header).getByRole('button', { name: 'Delete Plan my week' })).toBeDisabled())
  })
})
