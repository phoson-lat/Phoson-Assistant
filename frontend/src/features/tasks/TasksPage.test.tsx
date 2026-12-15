import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { DelegatedTask, DelegatedTaskDetail } from '@/lib/api'
import { renderAt } from '@/test/render'
import TasksPage from './TasksPage'

type Reply = { status: number; body: unknown }

const at = '2026-11-29T15:00:00Z'

const baseTask: DelegatedTask = {
  id: 1,
  title: 'Review pull requests',
  instructions: 'Review the open pull requests.',
  subagent_name: 'Task assistant',
  trigger_kind: 'manual',
  schedule_cron: null,
  schedule_timezone: null,
  next_run_at: null,
  last_run_at: at,
  enabled: true,
  status: 'completed',
  conversation_id: 11,
  webhook_configured: false,
  created_at: at,
  updated_at: at,
}

const scheduledTask: DelegatedTask = {
  ...baseTask,
  id: 2,
  title: 'Morning brief',
  trigger_kind: 'schedule',
  schedule_cron: '0 8 * * 1-5',
  schedule_timezone: 'UTC',
  next_run_at: '2026-11-30T14:00:00Z',
  status: 'scheduled',
  conversation_id: 12,
}

const failedTask: DelegatedTask = {
  ...baseTask,
  id: 3,
  title: 'Weekly metrics report',
  status: 'failed',
  conversation_id: 13,
}

const detail: DelegatedTaskDetail = {
  ...baseTask,
  executions: [
    { id: 41, status: 'done', attempts: 1, created_at: at, finished_at: at, prompt_preview: 'Review the open pull requests.' },
  ],
}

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

describe('TasksPage', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => vi.unstubAllGlobals())

  it('loads tasks and filters by state group', async () => {
    mockServer({ 'GET /api/tasks': { status: 200, body: [baseTask, scheduledTask, failedTask] } })
    renderAt('/tasks', '/tasks', <TasksPage />)
    expect(await screen.findByText('Review pull requests')).toBeInTheDocument()
    expect(screen.getByText('Morning brief')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Finished' }))
    expect(screen.queryByText('Morning brief')).not.toBeInTheDocument()
    expect(screen.getByText('Weekly metrics report')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'Scheduled' }))
    expect(screen.getByText('Morning brief')).toBeInTheDocument()
    expect(screen.queryByText('Review pull requests')).not.toBeInTheDocument()
  })

  it('expands a task to show stored executions', async () => {
    mockServer({
      'GET /api/tasks': { status: 200, body: [baseTask] },
      'GET /api/tasks/1': { status: 200, body: detail },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('Review pull requests')
    fireEvent.click(screen.getByRole('button', { name: /Review pull requests/ }))
    expect(await screen.findByText('Review the open pull requests.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open conversation' })).toBeInTheDocument()
  })

  it('creates a manual task and prepends it to the list', async () => {
    const created: DelegatedTask = { ...baseTask, id: 5, title: 'New research task', conversation_id: 15, status: 'queued' }
    const fetchMock = mockServer({
      'GET /api/tasks': { status: 200, body: [baseTask] },
      'POST /api/tasks': { status: 201, body: { ...created, webhook_token: null, webhook_path: null } },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('Review pull requests')
    fireEvent.click(screen.getByRole('button', { name: /New task/ }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'New research task' } })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Research the topic.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }))

    await waitFor(() => expect(screen.getByText('New research task')).toBeInTheDocument())
    expect(screen.getByRole('status')).toHaveTextContent('Task "New research task" created.')
    const call = fetchMock.mock.calls.find(([input, init]) => init?.method === 'POST' && String(input) === '/api/tasks')
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ title: 'New research task', trigger_kind: 'manual' })
  })

  it('creates a webhook task and shows the one-time URL', async () => {
    const created: DelegatedTask = { ...baseTask, id: 6, title: 'Webhook task', trigger_kind: 'webhook', conversation_id: 16, status: 'listening' }
    mockServer({
      'GET /api/tasks': { status: 200, body: [] },
      'POST /api/tasks': { status: 201, body: { ...created, webhook_token: 'token-value', webhook_path: '/api/webhooks/tasks/token-value' } },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('No tasks yet')
    fireEvent.click(screen.getByRole('button', { name: /New task/ }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Webhook task' } })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Handle the event.' } })
    fireEvent.change(screen.getByLabelText('Trigger'), { target: { value: 'webhook' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }))

    await waitFor(() => expect(screen.getByText('Webhook task')).toBeInTheDocument())
    expect(screen.getByRole('status')).toHaveTextContent('POST')
    expect(screen.getByRole('status')).toHaveTextContent('/api/webhooks/tasks/token-value')
  })

  it('shows an error and retries loading', async () => {
    let first = true
    const fetchMock = vi.fn(async () => {
      if (first) {
        first = false
        return new Response(JSON.stringify({ detail: 'Tasks unavailable' }), { status: 500, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify([baseTask]), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/tasks', '/tasks', <TasksPage />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Tasks unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('Review pull requests')).toBeInTheDocument()
  })

  it('pauses and resumes a scheduled task', async () => {
    const pausedTask: DelegatedTask = { ...scheduledTask, enabled: false, status: 'paused', next_run_at: null }
    mockServer({
      'GET /api/tasks': { status: 200, body: [scheduledTask] },
      'GET /api/tasks/2': { status: 200, body: { ...scheduledTask, executions: [] } },
      'PATCH /api/tasks/2': { status: 200, body: pausedTask },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('Morning brief')
    fireEvent.click(screen.getByRole('button', { name: /Morning brief/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Task "Morning brief" paused.'))
    expect(screen.getAllByText('Paused').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument()
  })

  it('resumes a paused task', async () => {
    const pausedTask: DelegatedTask = { ...scheduledTask, enabled: false, status: 'paused', next_run_at: null }
    mockServer({
      'GET /api/tasks': { status: 200, body: [pausedTask] },
      'GET /api/tasks/2': { status: 200, body: { ...pausedTask, executions: [] } },
      'PATCH /api/tasks/2': { status: 200, body: scheduledTask },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('Morning brief')
    fireEvent.click(screen.getByRole('button', { name: /Morning brief/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Task "Morning brief" resumed.'))
    expect(screen.getAllByText('Scheduled').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument()
  })

  it('deletes a task after confirmation', async () => {
    mockServer({
      'GET /api/tasks': { status: 200, body: [baseTask] },
      'GET /api/tasks/1': { status: 200, body: detail },
      'DELETE /api/tasks/1': { status: 204, body: null },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('Review pull requests')
    fireEvent.click(screen.getByRole('button', { name: /Review pull requests/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Review pull requests' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete' }))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Task "Review pull requests" deleted.'))
    expect(screen.queryByText('Review pull requests')).not.toBeInTheDocument()
  })
})
