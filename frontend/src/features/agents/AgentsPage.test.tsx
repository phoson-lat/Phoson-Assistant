import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Agent } from '@/lib/api'
import { renderAt } from '@/test/render'
import AgentsPage from './AgentsPage'

const at = '2026-12-15T15:00:00Z'

const agent = (id: number, name: string, extra: Partial<Agent> = {}): Agent => ({
  id, name, role: '', instructions: '', goals: '', is_primary: false, task_count: 0, running_count: 0, queued_count: 0,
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
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ name: 'Briefer', role: 'Writes the morning brief', instructions: '', goals: '' })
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
})
