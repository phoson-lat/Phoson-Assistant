import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { StaticSession } from '@/test/render'
import { ModelsSection } from './ModelsSection'

type Reply = { status: number; body: unknown }

/** Answers by "METHOD path", in order for repeated requests (the last reply repeats). */
function mockServer(routes: Record<string, Reply | Reply[]>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`
    const entry = routes[key]
    const reply = Array.isArray(entry) ? (entry.length > 1 ? entry.shift() : entry[0]) : entry
    if (!reply) throw new Error(`Unexpected request: ${key}`)
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const bodyOf = (fetchMock: ReturnType<typeof mockServer>, key: string) => {
  const call = fetchMock.mock.calls.find(([input, init]) => `${init?.method ?? 'GET'} ${String(input)}` === key)
  return call?.[1]?.body ? JSON.parse(call[1].body as string) : undefined
}

const CATALOG = [
  { id: 'openai', name: 'OpenAI', requires_api_key: true, requires_base_url: false },
  { id: 'anthropic', name: 'Anthropic', requires_api_key: true, requires_base_url: false },
  { id: 'openrouter', name: 'OpenRouter', requires_api_key: true, requires_base_url: false },
  { id: 'ollama', name: 'Ollama', requires_api_key: false, requires_base_url: true },
  { id: 'chatgpt', name: 'ChatGPT', requires_api_key: false, requires_base_url: false },
]
const at = '2026-11-29T15:00:00Z'
const OPENAI = { id: 1, name: 'My OpenAI', provider: 'openai', base_url: 'https://api.openai.com/v1', has_api_key: true, created_at: at, updated_at: at }
const CHATGPT = { id: 12, name: 'Mi ChatGPT', provider: 'chatgpt', base_url: 'https://chatgpt.com/backend-api/codex', has_api_key: true, created_at: at, updated_at: at }
const AGENT = { provider_connection_id: 1, provider_connection_name: 'My OpenAI', provider: 'openai', model: 'gpt-4.1-mini' }
const MODELS = [
  { id: 'gpt-4.1-mini', name: 'gpt-4.1-mini' },
  { id: 'gpt-4.1', name: 'gpt-4.1' },
]

const ok = (body: unknown) => ({ status: 200, body })
const base = (overrides: Record<string, Reply | Reply[]> = {}) => ({
  'GET /api/providers/catalog': ok(CATALOG),
  'GET /api/users/me/provider-connections': ok([OPENAI]),
  'GET /api/users/me/agent/model': ok(AGENT),
  'GET /api/users/me/provider-connections/1/models': ok(MODELS),
  ...overrides,
})

const renderSection = () =>
  render(
    <StaticSession>
      <ModelsSection />
    </StaticSession>,
  )

const agentCard = () => screen.getByRole('form', { name: 'Agent model' })
const providerRow = (name: string) => screen.getByText(name, { selector: 'p' }).closest('li') as HTMLElement
const dialog = () => screen.getByRole('dialog')

describe('ModelsSection', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => vi.unstubAllGlobals())

  it('shows saved connections as untested and the agent model in a dropdown', async () => {
    mockServer(base())
    renderSection()
    expect(await screen.findByText('My OpenAI', { selector: 'p' })).toBeInTheDocument()
    expect(within(providerRow('My OpenAI')).getByText('Saved · not tested')).toBeInTheDocument()
    expect(within(providerRow('My OpenAI')).getByText('Used by the agent')).toBeInTheDocument()
    expect(within(agentCard()).getByRole('combobox', { name: 'Model: gpt-4.1-mini' })).toBeInTheDocument()
    expect(within(agentCard()).getByText('In use: gpt-4.1-mini via My OpenAI')).toBeInTheDocument()
  })

  it('picks another model from the dropdown and saves it', async () => {
    const fetchMock = mockServer(base({ 'PUT /api/users/me/agent/model': ok({ ...AGENT, model: 'gpt-4.1' }) }))
    renderSection()
    const save = within(await screen.findByRole('form', { name: 'Agent model' })).getByRole('button', { name: 'Save changes' })
    expect(save).toBeDisabled()
    fireEvent.click(within(agentCard()).getByRole('combobox', { name: /^Model/ }))
    const options = await screen.findByRole('listbox')
    expect(within(options).getByRole('option', { name: /gpt-4\.1-mini/ })).toHaveAttribute('aria-selected')
    fireEvent.click(within(options).getByRole('option', { name: 'gpt-4.1' }))
    expect(within(agentCard()).getByRole('combobox', { name: 'Model: gpt-4.1' })).toBeInTheDocument()
    fireEvent.click(save)
    expect(await within(agentCard()).findByText('Saved')).toBeInTheDocument()
    expect(bodyOf(fetchMock, 'PUT /api/users/me/agent/model')).toEqual({ provider_connection_id: 1, model: 'gpt-4.1' })
  })

  it('keeps the dropdown usable when the model list fails: retry, or type an ID', async () => {
    mockServer(base({ 'GET /api/users/me/provider-connections/1/models': [{ status: 502, body: { detail: 'Provider request failed' } }, ok([])] }))
    renderSection()
    await screen.findByText('My OpenAI', { selector: 'p' })
    fireEvent.click(within(agentCard()).getByRole('combobox', { name: /^Model/ }))
    expect(await screen.findByText(/could not load models/i)).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText(/type an ID/), { target: { value: 'my-custom-model' } })
    fireEvent.click(await screen.findByRole('option', { name: /Use my-custom-model/ }))
    expect(within(agentCard()).getByRole('combobox', { name: 'Model: my-custom-model' })).toBeInTheDocument()

    fireEvent.click(within(agentCard()).getByRole('combobox', { name: /^Model/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(/has no models available/i)).toBeInTheDocument()
  })

  it('reports when no agent model is configured yet', async () => {
    mockServer(base({ 'GET /api/users/me/agent/model': { status: 404, body: { detail: 'Agent model is not configured' } } }))
    renderSection()
    expect(await screen.findByText('No model chosen yet.')).toBeInTheDocument()
  })

  it('tests a connection and tells working from failing', async () => {
    mockServer(base({ 'POST /api/users/me/provider-connections/1/test': [ok({ ok: true }), { status: 502, body: { detail: 'Provider request failed' } }] }))
    renderSection()
    await screen.findByText('My OpenAI', { selector: 'p' })
    fireEvent.click(within(providerRow('My OpenAI')).getByRole('button', { name: 'Test' }))
    expect(await within(providerRow('My OpenAI')).findByText('Connection works')).toBeInTheDocument()
    fireEvent.click(within(providerRow('My OpenAI')).getByRole('button', { name: 'Test' }))
    expect(await within(providerRow('My OpenAI')).findByText(/rejected the request or could not be reached/i)).toBeInTheDocument()
  })

  it('adds a provider with its key and shows it as saved but not tested', async () => {
    const created = { id: 2, name: 'Anthropic', provider: 'anthropic', base_url: 'https://api.anthropic.com/v1', has_api_key: true, created_at: at, updated_at: at }
    const fetchMock = mockServer(base({ 'POST /api/users/me/provider-connections': { status: 201, body: created } }))
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: 'Add provider' }))
    fireEvent.click(within(dialog()).getByRole('radio', { name: 'Anthropic' }))
    expect(within(dialog()).getByLabelText('Name')).toHaveValue('Anthropic')
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Add provider' }))
    expect(within(dialog()).getByText('Enter the API key.')).toBeInTheDocument()

    fireEvent.change(within(dialog()).getByLabelText('API key'), { target: { value: 'sk-ant-secret' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Add provider' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(bodyOf(fetchMock, 'POST /api/users/me/provider-connections')).toEqual({ name: 'Anthropic', provider: 'anthropic', api_key: 'sk-ant-secret' })
    expect(within(providerRow('Anthropic')).getByText('Saved · not tested')).toBeInTheDocument()
  })

  it('explains an Ollama address the server does not allow', async () => {
    mockServer(base({ 'POST /api/users/me/provider-connections': { status: 422, body: { detail: 'Ollama URL must exactly match a configured safe allowlist entry' } } }))
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: 'Add provider' }))
    fireEvent.click(within(dialog()).getByRole('radio', { name: 'Ollama' }))
    expect(within(dialog()).getByLabelText('API key (optional)')).toBeInTheDocument()
    fireEvent.change(within(dialog()).getByLabelText('Ollama address'), { target: { value: 'http://192.168.1.20:11434' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Add provider' }))
    expect(await within(dialog()).findByText(/PHOSON_OLLAMA_ALLOWLIST/)).toBeInTheDocument()
    expect(within(dialog()).getByLabelText('Ollama address')).toHaveAttribute('aria-invalid', 'true')
  })

  it('separates missing server encryption from a bad key', async () => {
    mockServer(base({ 'POST /api/users/me/provider-connections': { status: 503, body: { detail: 'Credential encryption is not configured' } } }))
    renderSection()
    fireEvent.click(await screen.findByRole('button', { name: 'Add provider' }))
    fireEvent.change(within(dialog()).getByLabelText('API key'), { target: { value: 'sk-secret' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Add provider' }))
    expect(await within(dialog()).findByRole('alert')).toHaveTextContent(/PHOSON_CREDENTIAL_KEY; your key or account is not the problem/)
  })

  it('edits a connection without resending or showing the saved key', async () => {
    const fetchMock = mockServer(base({ 'PATCH /api/users/me/provider-connections/1': ok({ ...OPENAI, name: 'Work OpenAI' }) }))
    renderSection()
    await screen.findByText('My OpenAI', { selector: 'p' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit My OpenAI' }))
    const keyField = within(dialog()).getByLabelText('API key')
    expect(keyField).toHaveValue('')
    expect(keyField).toHaveAttribute('placeholder', 'Saved key (hidden)')
    fireEvent.change(within(dialog()).getByLabelText('Name'), { target: { value: 'Work OpenAI' } })
    fireEvent.click(within(dialog()).getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(bodyOf(fetchMock, 'PATCH /api/users/me/provider-connections/1')).toEqual({ name: 'Work OpenAI' })
    expect(screen.getByText('Work OpenAI', { selector: 'p' })).toBeInTheDocument()
  })

  it('deletes the connection the agent uses after confirming, clearing the agent model', async () => {
    mockServer(base({ 'DELETE /api/users/me/provider-connections/1': { status: 204, body: null } }))
    renderSection()
    await screen.findByText('My OpenAI', { selector: 'p' })
    fireEvent.click(screen.getByRole('button', { name: 'Delete My OpenAI' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Delete My OpenAI?' })
    expect(confirm).toHaveTextContent(/agent will have no model/i)
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText(/No providers yet/)).toBeInTheDocument()
    expect(screen.getByText(/Add a provider below/)).toBeInTheDocument()
  })

  describe('ChatGPT', () => {
    it('shows a signed-in connection without testing and lists its models', async () => {
      const fetchMock = mockServer(
        base({
          'GET /api/users/me/provider-connections': ok([CHATGPT]),
          'GET /api/users/me/agent/model': { status: 404, body: { detail: 'Agent model is not configured' } },
          'GET /api/users/me/provider-connections/12/models': ok([{ id: 'gpt-5.5', name: 'GPT-5.5' }]),
          'PUT /api/users/me/agent/model': ok({ provider_connection_id: 12, provider_connection_name: 'Mi ChatGPT', provider: 'chatgpt', model: 'gpt-5.5' }),
        }),
      )
      renderSection()
      await screen.findByText('Mi ChatGPT', { selector: 'p' })
      const row = providerRow('Mi ChatGPT')
      expect(within(row).getByText(/Signed in with ChatGPT/)).toBeInTheDocument()
      expect(within(row).getByText('Connected · testing not available yet')).toBeInTheDocument()
      expect(within(row).queryByRole('button', { name: 'Test' })).not.toBeInTheDocument()

      fireEvent.click(within(agentCard()).getByRole('combobox', { name: 'Choose a model' }))
      fireEvent.click(await screen.findByRole('option', { name: /GPT-5\.5/ }))
      fireEvent.click(within(agentCard()).getByRole('button', { name: 'Save changes' }))
      expect(await within(agentCard()).findByText('Saved')).toBeInTheDocument()
      expect(bodyOf(fetchMock, 'PUT /api/users/me/agent/model')).toEqual({ provider_connection_id: 12, model: 'gpt-5.5' })
    })

    it('falls back to typing an ID when a provider answers 501', async () => {
      mockServer(
        base({
          'GET /api/users/me/provider-connections': ok([CHATGPT]),
          'GET /api/users/me/provider-connections/12/models': { status: 501, body: { detail: 'Not supported yet' } },
        }),
      )
      renderSection()
      await screen.findByText('Mi ChatGPT', { selector: 'p' })
      fireEvent.click(within(agentCard()).getByRole('combobox', { name: /Model|Choose a model/ }))
      expect(await screen.findByText(/cannot list its models yet/i)).toBeInTheDocument()
    })

    it('connects with a device code instead of the API key form, then offers the new connection for the agent', async () => {
      mockServer(
        base({
          'POST /api/users/me/provider-connections/chatgpt/device/start': {
            status: 201,
            body: { authorization_id: 3, user_code: 'ABCD-EFGH', verification_uri: 'https://auth.openai.com/codex/device', expires_in: 900, interval: 1 },
          },
          'POST /api/users/me/provider-connections/chatgpt/device/poll/3': ok({ status: 'complete', provider_connection_id: 12 }),
          'GET /api/users/me/provider-connections': [ok([OPENAI]), ok([OPENAI, CHATGPT])],
          'GET /api/users/me/provider-connections/12/models': ok([{ id: 'gpt-5.5', name: 'GPT-5.5' }]),
        }),
      )
      renderSection()
      fireEvent.click(await screen.findByRole('button', { name: 'Add provider' }))
      fireEvent.click(within(dialog()).getByRole('radio', { name: 'ChatGPT' }))
      expect(within(dialog()).queryByLabelText(/API key/)).not.toBeInTheDocument()
      expect(within(dialog()).queryByRole('button', { name: 'Add provider' })).not.toBeInTheDocument()

      fireEvent.click(within(dialog()).getByRole('button', { name: 'Get a sign-in code' }))
      expect(await within(dialog()).findByText('ABCD-EFGH')).toBeInTheDocument()
      expect(await within(dialog()).findByText('ChatGPT connected.', {}, { timeout: 3000 })).toBeInTheDocument()

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(), { timeout: 3000 })
      expect(screen.getByText('Mi ChatGPT', { selector: 'p' })).toBeInTheDocument()
      expect(within(agentCard()).getByRole('combobox', { name: 'Provider account' })).toHaveTextContent('Mi ChatGPT')
      expect(within(agentCard()).getByRole('combobox', { name: 'Choose a model' })).toBeInTheDocument()
    })

    it('only renames a ChatGPT connection when editing', async () => {
      mockServer(base({ 'GET /api/users/me/provider-connections': ok([CHATGPT]) }))
      renderSection()
      await screen.findByText('Mi ChatGPT', { selector: 'p' })
      fireEvent.click(screen.getByRole('button', { name: 'Edit Mi ChatGPT' }))
      expect(within(dialog()).getByLabelText('Name')).toHaveValue('Mi ChatGPT')
      expect(within(dialog()).queryByLabelText(/API key/)).not.toBeInTheDocument()
      expect(within(dialog()).getByText(/delete this connection and connect ChatGPT again/i)).toBeInTheDocument()
    })
  })
})
