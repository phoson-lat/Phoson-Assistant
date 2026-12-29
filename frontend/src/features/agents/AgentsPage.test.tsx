import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Agent } from '@/lib/api'
import { renderAt } from '@/test/render'
import AgentsPage from './AgentsPage'

const at = '2026-12-15T15:00:00Z'

const agent = (id: number, name: string, extra: Partial<Agent> = {}): Agent => ({
  id, name, role: '', instructions: '', goals: '', is_primary: false,
  provider_connection_id: null, provider_connection_name: null, provider: null, model: null, task_count: 0, running_count: 0, queued_count: 0,
  created_at: at, updated_at: at, ...extra,
})

const primary = agent(1, 'Phoson', { is_primary: true, role: 'Primary assistant', task_count: 1 })
const reviewer = agent(2, 'Reviewer', { role: 'Reviews pull requests', goals: 'Catch bugs before merge.', task_count: 3, running_count: 1 })
const writer = agent(3, 'Writer', { role: 'Drafts posts' })

type Reply = { status: number; body: unknown }

function mockServer(routes: Record<string, Reply>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`
    const reply = routes[key]
    if (!reply) throw new Error(`Unexpected request: ${key}`)
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const card = (name: string) => screen.getByRole('listitem', { name })

describe('AgentsPage', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => vi.unstubAllGlobals())

  it('shows the team with the primary agent, activity and task links', async () => {
    mockServer({ 'GET /api/agents': { status: 200, body: [primary, reviewer, writer] } })
    renderAt('/agents', '/agents', <AgentsPage />)

    expect(await screen.findByRole('heading', { name: 'Agents', level: 1 })).toBeInTheDocument()
    await screen.findByRole('listitem', { name: 'Reviewer' })
    expect(within(card('Phoson')).getByText('Primary')).toBeInTheDocument()
    expect(within(card('Phoson')).queryByRole('button', { name: 'Delete Phoson' })).not.toBeInTheDocument()
    expect(within(card('Reviewer')).getByText('Working on 1 run')).toBeInTheDocument()
    expect(within(card('Reviewer')).getByText('Catch bugs before merge.')).toBeInTheDocument()
    expect(within(card('Reviewer')).getByRole('link', { name: /3 tasks/ })).toHaveAttribute('href', '/tasks?agent=2')
    expect(within(card('Writer')).getByText('Idle')).toBeInTheDocument()
    expect(screen.getByText('1 agent working')).toBeInTheDocument()
  })

  it('creates an agent', async () => {
    const created = agent(4, 'Briefer', { role: 'Writes the morning brief' })
    const fetchMock = mockServer({
      'GET /api/agents': { status: 200, body: [primary] },
      'POST /api/agents': { status: 201, body: created },
    })
    renderAt('/agents', '/agents', <AgentsPage />)
    await screen.findByRole('listitem', { name: 'Phoson' })
    fireEvent.click(screen.getByRole('button', { name: /New agent/ }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Briefer' } })
    fireEvent.change(screen.getByLabelText('Role'), { target: { value: 'Writes the morning brief' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create agent' }))

    expect(await screen.findByRole('listitem', { name: 'Briefer' })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Briefer joined your team.')
    const call = fetchMock.mock.calls.find(([input, init]) => init?.method === 'POST' && String(input) === '/api/agents')
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      name: 'Briefer', role: 'Writes the morning brief', instructions: '', goals: '', provider_connection_id: null, model: null,
    })
  })

  it('gives an agent its own provider and model', async () => {
    const connection = { id: 7, name: 'OpenRouter', provider: 'openrouter', base_url: '', has_api_key: true, created_at: at, updated_at: at }
    const updated = { ...writer, provider_connection_id: 7, provider_connection_name: 'OpenRouter', provider: 'openrouter', model: 'deepseek/deepseek-v4' }
    const fetchMock = mockServer({
      'GET /api/agents': { status: 200, body: [primary, writer] },
      'GET /api/users/me/provider-connections': { status: 200, body: [connection] },
      'GET /api/users/me/provider-connections/7/models': { status: 200, body: [{ id: 'deepseek/deepseek-v4', name: 'DeepSeek V4' }] },
      'PATCH /api/agents/3': { status: 200, body: updated },
    })
    renderAt('/agents', '/agents', <AgentsPage />)
    await screen.findByRole('listitem', { name: 'Writer' })
    expect(within(card('Writer')).getByText('Default model')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Edit Writer' }))
    const provider = screen.getByLabelText('Provider')
    await within(provider).findByRole('option', { name: 'OpenRouter' })
    fireEvent.change(provider, { target: { value: '7' } })
    await waitFor(() => expect(document.querySelector('#agent-model-options option[value="deepseek/deepseek-v4"]')).toHaveTextContent('DeepSeek V4'))
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a model for this provider.')
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'deepseek v4' } })
    expect(screen.getByText(/Not in this provider's model list/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Model'), { target: { value: 'deepseek/deepseek-v4' } })
    expect(screen.queryByText(/Not in this provider's model list/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(within(card('Writer')).getByText('deepseek-v4')).toBeInTheDocument())
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ provider_connection_id: 7, model: 'deepseek/deepseek-v4' })
  })

  it('edits the primary agent and shows server errors', async () => {
    const fetchMock = mockServer({
      'GET /api/agents': { status: 200, body: [primary, writer] },
      'PATCH /api/agents/1': { status: 409, body: { detail: 'You already have an agent with this name' } },
    })
    renderAt('/agents', '/agents', <AgentsPage />)
    await screen.findByRole('listitem', { name: 'Phoson' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Phoson' }))
    expect(screen.getByLabelText('Name')).toHaveValue('Phoson')
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Writer' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('You already have an agent with this name')
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ name: 'Writer', role: 'Primary assistant' })
    expect(JSON.parse(String(call?.[1]?.body))).not.toHaveProperty('model')
    expect(screen.queryByLabelText('Provider')).not.toBeInTheDocument()
  })

  it('deletes an agent without tasks after confirming, and blocks one with tasks', async () => {
    mockServer({
      'GET /api/agents': { status: 200, body: [primary, reviewer, writer] },
      'DELETE /api/agents/3': { status: 204, body: null },
    })
    renderAt('/agents', '/agents', <AgentsPage />)
    await screen.findByRole('listitem', { name: 'Writer' })
    expect(within(card('Reviewer')).getByRole('button', { name: 'Delete Reviewer' })).toBeDisabled()

    fireEvent.click(within(card('Writer')).getByRole('button', { name: 'Delete Writer' }))
    const confirm = screen.getByRole('alertdialog', { name: 'Delete Writer?' })
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete' }))

    await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Writer' })).not.toBeInTheDocument())
    expect(screen.getByRole('status')).toHaveTextContent('Writer deleted.')
  })

  it('shows and saves the agent memory with its version', async () => {
    const memory = { content: 'Repo uses pnpm.', version: 3, updated_at: at, limit: 12000 }
    const fetchMock = mockServer({
      'GET /api/agents': { status: 200, body: [primary, writer] },
      'GET /api/agents/3/memory': { status: 200, body: memory },
      'PUT /api/agents/3/memory': { status: 200, body: { ...memory, content: 'Repo uses pnpm 10.', version: 4 } },
    })
    renderAt('/agents', '/agents', <AgentsPage />)
    await screen.findByRole('listitem', { name: 'Writer' })
    fireEvent.click(screen.getByRole('button', { name: 'Memory of Writer' }))
    const editor = await screen.findByLabelText('Memory')
    expect(editor).toHaveValue('Repo uses pnpm.')
    expect(screen.getByText(`15 / ${(12000).toLocaleString()}`)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save memory' })).toBeDisabled()
    fireEvent.change(editor, { target: { value: 'Repo uses pnpm 10.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save memory' }))

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent("Writer's memory saved."))
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ content: 'Repo uses pnpm 10.', version: 3 })
  })

  it('opens a topic and undoes a change', async () => {
    const memory = { content: 'Repo uses pnpm.', version: 3, updated_at: at, limit: 12000 }
    const fetchMock = mockServer({
      'GET /api/agents': { status: 200, body: [primary, writer] },
      'GET /api/agents/3/memory': { status: 200, body: memory },
      'GET /api/agents/3/memory/topics': { status: 200, body: [{ name: 'Atlas', content: 'Ships Fridays.', version: 1, updated_at: at, limit: 8000 }] },
      'GET /api/agents/3/memory/history': { status: 200, body: [{ id: 7, topic: 'Atlas', before: '', after: 'Ships Fridays.', author: 'agent', created_at: at }] },
      'POST /api/agents/3/memory/history/7/undo': { status: 200, body: {} },
      'PUT /api/agents/3/memory': { status: 200, body: { ...memory, content: 'Repo uses pnpm 10.', version: 4 } },
    })
    renderAt('/agents', '/agents', <AgentsPage />)
    await screen.findByRole('listitem', { name: 'Writer' })
    fireEvent.click(screen.getByRole('button', { name: 'Memory of Writer' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Atlas' }))
    expect(screen.getByLabelText('Topic notes')).toHaveValue('Ships Fridays.')
    fireEvent.click(screen.getByRole('button', { name: 'History' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/memory/history/7/undo'))).toBe(true))
  })

  it('offers to reload when the agent changed its memory meanwhile', async () => {
    let version = 1
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input)}`
      if (key === 'GET /api/agents') return Response.json([primary, writer])
      if (key === 'GET /api/agents/3/memory') return Response.json({ content: `Notes v${version}`, version, updated_at: at, limit: 12000 })
      if (key === 'PUT /api/agents/3/memory') {
        version = 2
        return Response.json({ detail: 'The agent updated its memory while you were editing.' }, { status: 409 })
      }
      throw new Error(`Unexpected request: ${key}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/agents', '/agents', <AgentsPage />)
    await screen.findByRole('listitem', { name: 'Writer' })
    fireEvent.click(screen.getByRole('button', { name: 'Memory of Writer' }))
    fireEvent.change(await screen.findByLabelText('Memory'), { target: { value: 'My edit' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save memory' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('The agent updated its memory')
    fireEvent.click(screen.getByRole('button', { name: 'Reload' }))
    await waitFor(() => expect(screen.getByLabelText('Memory')).toHaveValue('Notes v2'))
  })

  it('never offers one agent the notes of another when loading fails', async () => {
    mockServer({
      'GET /api/agents': { status: 200, body: [primary, reviewer, writer] },
      'GET /api/agents/3/memory': { status: 200, body: { content: 'Writer notes', version: 1, updated_at: at, limit: 12000 } },
      'GET /api/agents/2/memory': { status: 500, body: { detail: 'Database is down' } },
    })
    renderAt('/agents', '/agents', <AgentsPage />)
    await screen.findByRole('listitem', { name: 'Writer' })
    fireEvent.click(screen.getByRole('button', { name: 'Memory of Writer' }))
    expect(await screen.findByLabelText('Memory')).toHaveValue('Writer notes')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Memory of Reviewer' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Database is down')
    expect(screen.queryByLabelText('Memory')).not.toBeInTheDocument()
  })
})
