import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderAt } from '@/test/render'
import ChatPage from './ChatPage'

type Reply = { status: number; body: unknown }

const at = '2026-11-29T15:00:00Z'
const OPENAI = { id: 1, name: 'My OpenAI', provider: 'openai', base_url: 'https://api.openai.com/v1', has_api_key: true, created_at: at, updated_at: at }
const CHATGPT = { id: 12, name: 'Mi ChatGPT', provider: 'chatgpt', base_url: 'https://chatgpt.com/backend-api/codex', has_api_key: true, created_at: at, updated_at: at }
const AGENT = { provider_connection_id: 1, provider_connection_name: 'My OpenAI', provider: 'openai', model: 'gpt-4.1-mini' }
const ok = (body: unknown) => ({ status: 200, body })

/** Answers by "METHOD path"; the last reply in a list repeats. Records every call. */
function mockServer(routes: Record<string, Reply | Reply[]>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`
    const entry = routes[key]
    const reply = Array.isArray(entry) ? (entry.length > 1 ? entry.shift() : entry[0]) : entry
    if (!reply) throw new Error(`Unexpected request: ${key}`)
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const putBody = (fetchMock: ReturnType<typeof mockServer>) => {
  const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
  return call ? JSON.parse(call[1]!.body as string) : undefined
}

const renderChat = () => renderAt('/chat', '/chat/:threadId?', <ChatPage />)

describe('ModelPicker in the composer', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => vi.unstubAllGlobals())

  it('shows the agent model and switches it from the live list', async () => {
    const fetchMock = mockServer({
      'GET /api/users/me/agent/model': ok(AGENT),
      'GET /api/users/me/provider-connections': ok([OPENAI]),
      'GET /api/users/me/provider-connections/1/models': ok([
        { id: 'gpt-4.1-mini', name: 'gpt-4.1-mini' },
        { id: 'gpt-4.1', name: 'gpt-4.1' },
      ]),
      'PUT /api/users/me/agent/model': ok({ ...AGENT, model: 'gpt-4.1' }),
    })
    renderChat()
    fireEvent.click(await screen.findByRole('button', { name: /Agent model: gpt-4\.1-mini/ }))
    const list = await screen.findByRole('dialog')
    expect(within(list).getByText(/next replies in every conversation/i)).toBeInTheDocument()
    fireEvent.click(await within(list).findByRole('option', { name: 'gpt-4.1' }))
    expect(await screen.findByRole('button', { name: /Agent model: gpt-4\.1\. / })).toBeInTheDocument()
    expect(putBody(fetchMock)).toEqual({ provider_connection_id: 1, model: 'gpt-4.1' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('sets how hard the model thinks, keeping the model', async () => {
    const fetchMock = mockServer({
      'GET /api/users/me/agent/model': ok(AGENT),
      'GET /api/users/me/provider-connections/1/models': ok([]),
      'PUT /api/users/me/agent/model': [ok({ ...AGENT, reasoning_effort: 'xhigh' }), ok({ ...AGENT, reasoning_effort: null })],
    })
    renderChat()
    fireEvent.click(await screen.findByRole('button', { name: 'Reasoning effort: Auto' }))
    fireEvent.change(await screen.findByRole('slider', { name: 'Reasoning effort' }), { target: { value: '3' } })
    expect(await screen.findByRole('button', { name: 'Reasoning effort: Very high' })).toBeInTheDocument()
    expect(putBody(fetchMock)).toEqual({ provider_connection_id: 1, model: 'gpt-4.1-mini', reasoning_effort: 'xhigh' })
    fireEvent.click(screen.getByRole('button', { name: /Auto — leave it to the model/ }))
    expect(await screen.findByRole('button', { name: 'Reasoning effort: Auto' })).toBeInTheDocument()
    const last = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT').at(-1)!
    expect(JSON.parse(last[1]!.body as string)).toEqual({ provider_connection_id: 1, model: 'gpt-4.1-mini', reasoning_effort: null })
  })

  it('uses a typed model ID for providers that cannot list models', async () => {
    const fetchMock = mockServer({
      'GET /api/users/me/agent/model': { status: 404, body: { detail: 'Agent model is not configured' } },
      'GET /api/users/me/provider-connections': ok([CHATGPT]),
      'GET /api/users/me/provider-connections/12/models': { status: 501, body: { detail: 'Not supported yet' } },
      'PUT /api/users/me/agent/model': ok({ provider_connection_id: 12, provider_connection_name: 'Mi ChatGPT', provider: 'chatgpt', model: 'my-model' }),
    })
    renderChat()
    // No model yet: the chat says so and the picker invites a choice.
    expect(await screen.findByText(/your agent has no model yet/i)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Choose the agent model' }))
    const list = await screen.findByRole('dialog')
    expect(await within(list).findByText(/cannot list its models yet/i)).toBeInTheDocument()
    fireEvent.change(within(list).getByPlaceholderText(/type an ID/), { target: { value: 'my-model' } })
    fireEvent.click(await within(list).findByRole('option', { name: /Use my-model/ }))
    expect(await screen.findByRole('button', { name: /Agent model: my-model/ })).toBeInTheDocument()
    expect(putBody(fetchMock)).toEqual({ provider_connection_id: 12, model: 'my-model' })
    // The notice clears with the shared state.
    await waitFor(() => expect(screen.queryByText(/your agent has no model yet/i)).not.toBeInTheDocument())
  })

  it('keeps working when one provider fails to list its models', async () => {
    mockServer({
      'GET /api/users/me/agent/model': ok(AGENT),
      'GET /api/users/me/provider-connections': ok([OPENAI]),
      'GET /api/users/me/provider-connections/1/models': { status: 502, body: { detail: 'Provider request failed' } },
    })
    renderChat()
    fireEvent.click(await screen.findByRole('button', { name: /Agent model/ }))
    expect(await within(await screen.findByRole('dialog')).findByText(/could not load this provider's models/i)).toBeInTheDocument()
  })

  it('reports a failed change without closing', async () => {
    mockServer({
      'GET /api/users/me/agent/model': ok(AGENT),
      'GET /api/users/me/provider-connections': ok([OPENAI]),
      'GET /api/users/me/provider-connections/1/models': ok([{ id: 'gpt-4.1', name: 'gpt-4.1' }]),
      'PUT /api/users/me/agent/model': { status: 404, body: { detail: 'Provider connection not found' } },
    })
    renderChat()
    fireEvent.click(await screen.findByRole('button', { name: /Agent model/ }))
    const list = await screen.findByRole('dialog')
    fireEvent.click(await within(list).findByRole('option', { name: 'gpt-4.1' }))
    expect(await within(list).findByRole('alert')).toHaveTextContent('Provider connection not found')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it("shows the model's name rather than its ID", async () => {
    mockServer({
      'GET /api/users/me/agent/model': ok({ provider_connection_id: 5, provider_connection_name: 'Work Anthropic', provider: 'anthropic', model: 'claude-sonnet-5-5' }),
      'GET /api/users/me/provider-connections/5/models': ok([{ id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }]),
    })
    renderChat()
    const button = await screen.findByRole('button', { name: /Agent model: Claude Sonnet 5\.5\. Change model/ })
    expect(button).toHaveTextContent('Claude Sonnet 5.5')
    expect(button).not.toHaveTextContent('claude-sonnet-5-5')
    // The ID stays available in the tooltip.
    expect(button).toHaveAttribute('title', expect.stringContaining('claude-sonnet-5-5'))
  })
})
