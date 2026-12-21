import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Agent, DelegatedTask, DelegatedTaskDetail } from '@/lib/api'
import { renderAt } from '@/test/render'
import { openSseResponse, sse, sseResponse } from '@/test/sse'
import TasksPage from './TasksPage'

type Reply = { status: number; body: unknown }

const at = '2026-11-29T15:00:00Z'

const baseTask: DelegatedTask = {
  id: 1,
  title: 'Review pull requests',
  instructions: 'Review the open pull requests.',
  agent_id: 1,
  agent_name: 'Phoson',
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

const agent = (id: number, name: string, extra: Partial<Agent> = {}): Agent => ({
  id, name, role: '', instructions: '', goals: '', is_primary: false,
  provider_connection_id: null, provider_connection_name: null, provider: null, model: null, task_count: 0, running_count: 0, queued_count: 0,
  created_at: at, updated_at: at, ...extra,
})

const team = [agent(1, 'Phoson', { is_primary: true, role: 'Primary assistant' }), agent(2, 'Reviewer', { role: 'Reviews pull requests' })]

/** Same format as the task row, in the machine's locale, so tests pass anywhere. */
const inZone = (iso: string, timeZone: string) =>
  new Intl.DateTimeFormat([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(iso))

const detail: DelegatedTaskDetail = {
  ...baseTask,
  executions: [
    { id: 41, status: 'done', attempts: 1, created_at: at, finished_at: at, prompt_preview: 'Review the open pull requests.' },
  ],
}

function mockServer(routes: Record<string, Reply>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`
    const reply = routes[key] ?? (key === 'GET /api/agents' ? { status: 200, body: team } : undefined)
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
    const timeline = await screen.findByRole('list', { name: 'Run timeline' })
    expect(within(timeline).getByText('Run #1')).toBeInTheDocument()
    expect(within(timeline).getByText('Review the open pull requests.')).toBeInTheDocument()
    expect(screen.getByText('Mission')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Open conversation' })).toBeInTheDocument()
  })

  it('shows how many agents are working', async () => {
    const runningTask: DelegatedTask = { ...baseTask, id: 7, title: 'Triage inbox', status: 'running', conversation_id: 17 }
    mockServer({ 'GET /api/tasks': { status: 200, body: [runningTask, baseTask] } })
    renderAt('/tasks', '/tasks', <TasksPage />)
    expect(await screen.findByText('1 agent working')).toBeInTheDocument()
    expect(screen.getByText('Working…')).toBeInTheDocument()
  })

  it('streams the live activity of a running execution and keeps it when the run ends', async () => {
    const runningTask: DelegatedTask = { ...baseTask, status: 'running' }
    const stream = openSseResponse()
    let finished = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/tasks') return Response.json([finished ? baseTask : runningTask])
      if (url === '/api/tasks/1') {
        const status = finished ? 'done' : 'running'
        return Response.json({ ...(finished ? baseTask : runningTask), executions: [{ id: 42, status, attempts: 1, created_at: at, finished_at: finished ? at : null, prompt_preview: 'Review the open pull requests.' }] })
      }
      if (url === '/api/worker-tasks/42/events') return stream.response
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('Review pull requests')
    fireEvent.click(screen.getByRole('button', { name: /Review pull requests/ }))
    const live = await screen.findByLabelText('Live agent activity')
    expect(within(live).getByText('Agent is working')).toBeInTheDocument()

    stream.push(sse(1, 'attempt.started', { attempt: 1 }) + sse(2, 'assistant.delta', { attempt: 1, content: 'Found 3 open pull requests.' }))
    expect(await within(live).findByText('Found 3 open pull requests.')).toBeInTheDocument()

    finished = true
    stream.push(sse(3, 'assistant.completed', { attempt: 1, content: 'Found 3 open pull requests.' }))
    const kept = await screen.findByLabelText('Agent activity')
    expect(within(kept).getByText('Found 3 open pull requests.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Live agent activity')).not.toBeInTheDocument()
    // The row leaves the running state without waiting for the next poll.
    await waitFor(() => expect(screen.queryByText('Working…')).not.toBeInTheDocument())
    expect(screen.getAllByText('Completed').length).toBeGreaterThan(0)
  })

  it('stops a running execution from its timeline', async () => {
    const runningTask: DelegatedTask = { ...baseTask, status: 'running' }
    const stream = openSseResponse()
    let stopped = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/agents') return Response.json(team)
      if (url === '/api/tasks') return Response.json([stopped ? { ...baseTask, status: 'cancelled' } : runningTask])
      if (url === '/api/tasks/1') {
        return Response.json({ ...runningTask, executions: [{ id: 42, status: stopped ? 'cancelled' : 'running', attempts: 1, created_at: at, finished_at: stopped ? at : null, prompt_preview: 'Review the open pull requests.' }] })
      }
      if (url === '/api/worker-tasks/42/events') return stream.response
      if (url === '/api/worker-tasks/42/cancel' && init?.method === 'POST') {
        stopped = true
        return Response.json({ id: 42, status: 'cancelled' })
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('Review pull requests')
    fireEvent.click(screen.getByRole('button', { name: /Review pull requests/ }))
    await screen.findByLabelText('Live agent activity')

    fireEvent.click(screen.getByRole('button', { name: 'Stop run' }))
    expect(await screen.findByRole('button', { name: 'Stopping…' })).toBeDisabled()
    stream.push(sse(1, 'task.cancelled', { attempt: 1, was_running: true }))

    const kept = await screen.findByLabelText('Agent activity')
    expect(within(kept).getByText(/You stopped this run/)).toBeInTheDocument()
    await waitFor(() => expect(screen.getAllByText('Stopped').length).toBeGreaterThan(0))
    expect(screen.queryByRole('button', { name: /Stop run|Stopping/ })).not.toBeInTheDocument()
  })

  it('replays the trace of a finished run on demand', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/tasks') return Response.json([baseTask])
      if (url === '/api/tasks/1') return Response.json(detail)
      if (url === '/api/worker-tasks/41/events') {
        return sseResponse(
          sse(1, 'attempt.started', { attempt: 1 }),
          sse(2, 'tool.started', { attempt: 1, tool: 'sandbox_exec', call_id: 'c1', args: '{"command":"gh pr list"}' }),
          sse(3, 'tool.completed', { attempt: 1, tool: 'sandbox_exec', call_id: 'c1', success: true, duration_ms: 12 }),
          sse(4, 'assistant.completed', { attempt: 1, content: 'Two pull requests need review.' }),
        )
      }
      throw new Error(`Unexpected request: ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('Review pull requests')
    fireEvent.click(screen.getByRole('button', { name: /Review pull requests/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Show trace' }))
    // The replay panel is swapped for the kept trace once the stream ends; query it afresh.
    await waitFor(() => expect(within(screen.getByLabelText('Agent activity')).getByRole('button', { name: /1 tool used/ })).toBeInTheDocument())
    fireEvent.click(within(screen.getByLabelText('Agent activity')).getByRole('button', { name: /1 tool used/ }))
    expect(within(screen.getByLabelText('Agent activity')).getByText(/gh pr list/)).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/worker-tasks/41/events', expect.anything())

    fireEvent.click(screen.getByRole('button', { name: 'Hide trace' }))
    expect(screen.queryByLabelText('Agent activity')).not.toBeInTheDocument()
  })

  it('shows why a finished run failed', async () => {
    const failedDetail = { ...detail, status: 'failed', executions: [{ ...detail.executions[0], status: 'failed' }] }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/tasks') return Response.json([failedTask])
      if (url === '/api/tasks/3') return Response.json({ ...failedDetail, id: 3 })
      if (url === '/api/worker-tasks/41/events') {
        return sseResponse(sse(1, 'attempt.started', { attempt: 1 }), sse(2, 'task.failed', { attempt: 1, reason: 'error', detail: '429 rate limited' }))
      }
      throw new Error(`Unexpected request: ${url}`)
    }))
    renderAt('/tasks', '/tasks', <TasksPage />)
    fireEvent.click(await screen.findByRole('button', { name: /Weekly metrics report/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Show trace' }))
    await waitFor(() => expect(within(screen.getByLabelText('Agent activity')).getByRole('alert')).toHaveTextContent('Last error: 429 rate limited'))
  })

  it('says how many agents are queued when none is running', async () => {
    mockServer({ 'GET /api/tasks': { status: 200, body: [{ ...baseTask, status: 'queued' }] } })
    renderAt('/tasks', '/tasks', <TasksPage />)
    expect(await screen.findByText('1 agent queued')).toBeInTheDocument()
  })

  it('sends a follow-up instruction to the task agent', async () => {
    const fetchMock = mockServer({
      'GET /api/tasks': { status: 200, body: [baseTask] },
      'GET /api/tasks/1': { status: 200, body: detail },
      'POST /api/tasks/1/messages': { status: 202, body: { id: 90, conversation_id: 11, role: 'user', content: 'Also check drafts.', created_at: at } },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('Review pull requests')
    fireEvent.click(screen.getByRole('button', { name: /Review pull requests/ }))
    fireEvent.change(await screen.findByLabelText('Instruction for the agent'), { target: { value: 'Also check drafts.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Instruction sent to Phoson.'))
    const call = fetchMock.mock.calls.find(([input, init]) => init?.method === 'POST' && String(input) === '/api/tasks/1/messages')
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ content: 'Also check drafts.' })
    expect(screen.getByLabelText('Instruction for the agent')).toHaveValue('')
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

  it('assigns a new task to the chosen agent', async () => {
    const created: DelegatedTask = { ...baseTask, id: 6, title: 'Review PR 7', agent_id: 2, agent_name: 'Reviewer', conversation_id: 16, status: 'queued' }
    const fetchMock = mockServer({
      'GET /api/tasks': { status: 200, body: [] },
      'POST /api/tasks': { status: 201, body: { ...created, webhook_token: null, webhook_path: null } },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('No tasks yet')
    fireEvent.click(screen.getByRole('button', { name: /New task/ }))
    const select = screen.getByLabelText('Agent')
    await within(select).findByRole('option', { name: 'Reviewer · Reviews pull requests' })
    expect(select).toHaveValue('')
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Review PR 7' } })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Review it.' } })
    fireEvent.change(select, { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }))

    await waitFor(() => expect(screen.getByText('Review PR 7')).toBeInTheDocument())
    const call = fetchMock.mock.calls.find(([input, init]) => init?.method === 'POST' && String(input) === '/api/tasks')
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ agent_id: 2 })
    expect(screen.getByText('Reviewer')).toBeInTheDocument()
  })

  it('shows only the tasks of the agent in the link and can clear the filter', async () => {
    const reviewerTask: DelegatedTask = { ...scheduledTask, agent_id: 2, agent_name: 'Reviewer' }
    mockServer({ 'GET /api/tasks': { status: 200, body: [baseTask, reviewerTask] } })
    renderAt('/tasks?agent=2', '/tasks', <TasksPage />)
    expect(await screen.findByText('Morning brief')).toBeInTheDocument()
    expect(screen.queryByText('Review pull requests')).not.toBeInTheDocument()
    expect(await screen.findByText(/Owned by Reviewer/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /New task/ }))
    await waitFor(() => expect(screen.getByLabelText('Agent')).toHaveValue('2'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    fireEvent.click(screen.getByRole('button', { name: 'Show tasks from all agents' }))
    expect(await screen.findByText('Review pull requests')).toBeInTheDocument()
  })

  it('creates a one-time task for a date and time', async () => {
    const created: DelegatedTask = {
      ...baseTask, id: 8, title: 'Check the deploy', trigger_kind: 'once', conversation_id: 18, status: 'scheduled',
      schedule_timezone: 'America/Mexico_City', next_run_at: '2099-12-24T15:00:00Z', last_run_at: null,
    }
    const fetchMock = mockServer({
      'GET /api/tasks': { status: 200, body: [] },
      'POST /api/tasks': { status: 201, body: { ...created, webhook_token: null, webhook_path: null } },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('No tasks yet')
    fireEvent.click(screen.getByRole('button', { name: /New task/ }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Check the deploy' } })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Check the deploy status.' } })
    fireEvent.change(screen.getByLabelText('Trigger'), { target: { value: 'once' } })
    fireEvent.change(screen.getByLabelText('Run at'), { target: { value: '2099-12-24T09:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }))

    await waitFor(() => expect(screen.getByText('Check the deploy')).toBeInTheDocument())
    const call = fetchMock.mock.calls.find(([input, init]) => init?.method === 'POST' && String(input) === '/api/tasks')
    expect(JSON.parse(String(call?.[1]?.body))).toMatchObject({ trigger_kind: 'once', run_at: '2099-12-24T09:00', schedule_cron: null })
    expect(screen.getByText(`Once · ${inZone('2099-12-24T15:00:00Z', 'America/Mexico_City')} (America/Mexico_City)`)).toBeInTheDocument()
    expect(screen.getByText(/^Next: in \d+ days$/)).toBeInTheDocument()
  })

  it('asks for a future time before creating a one-time task', async () => {
    const fetchMock = mockServer({ 'GET /api/tasks': { status: 200, body: [] } })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('No tasks yet')
    fireEvent.click(screen.getByRole('button', { name: /New task/ }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Too late' } })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Something.' } })
    fireEvent.change(screen.getByLabelText('Trigger'), { target: { value: 'once' } })
    fireEvent.change(screen.getByLabelText('Run at'), { target: { value: '2020-01-01T09:00' } })
    fireEvent.submit(screen.getByRole('button', { name: 'Create task' }).closest('form')!)

    expect(await screen.findByRole('alert')).toHaveTextContent('Pick a time in the future.')
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })

  it('asks for a date before creating a one-time task without one', async () => {
    const fetchMock = mockServer({ 'GET /api/tasks': { status: 200, body: [] } })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('No tasks yet')
    fireEvent.click(screen.getByRole('button', { name: /New task/ }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'No date' } })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Something.' } })
    fireEvent.change(screen.getByLabelText('Trigger'), { target: { value: 'once' } })
    fireEvent.submit(screen.getByRole('button', { name: 'Create task' }).closest('form')!)

    expect(await screen.findByRole('alert')).toHaveTextContent('Pick a date and time.')
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })

  it('hides pause for a one-time task that already ran', async () => {
    const ran: DelegatedTask = { ...baseTask, trigger_kind: 'once', schedule_timezone: 'UTC', next_run_at: null, status: 'completed' }
    mockServer({
      'GET /api/tasks': { status: 200, body: [ran] },
      'GET /api/tasks/1': { status: 200, body: { ...ran, executions: [] } },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('Review pull requests')
    expect(screen.getByText(`Once · ${inZone(at, 'UTC')} (UTC)`)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Review pull requests/ }))
    await screen.findByText('No executions yet.')
    expect(screen.queryByRole('button', { name: 'Pause' })).not.toBeInTheDocument()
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

  it('creates a GitHub task for the repositories picked', async () => {
    const filter = { repositories: ['octo/web'], base_branches: ['main'], labels: [], ignore_authors: [], include_drafts: false, ignore_bots: true, mentions: true }
    const created: DelegatedTask = { ...baseTask, id: 7, title: 'PR reviews', trigger_kind: 'github', conversation_id: 17, status: 'listening', github_filter: filter }
    const fetchMock = mockServer({
      'GET /api/tasks': { status: 200, body: [] },
      'GET /api/github': { status: 200, body: { app: { slug: 'phoson-bot' }, installations: [{ id: 9, suspended: false }], deliveries: [] } },
      'GET /api/github/installations/9/repositories': { status: 200, body: [
        { full_name: 'octo/web', private: true, default_branch: 'main', html_url: 'https://github.com/octo/web' },
        { full_name: 'octo/api', private: false, default_branch: 'main', html_url: 'https://github.com/octo/api' },
      ] },
      'POST /api/tasks': { status: 201, body: { ...created, webhook_token: null, webhook_path: null } },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    await screen.findByText('No tasks yet')
    fireEvent.click(screen.getByRole('button', { name: /New task/ }))
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'PR reviews' } })
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Review for bugs.' } })
    fireEvent.change(screen.getByLabelText('Trigger'), { target: { value: 'github' } })
    expect(await screen.findByLabelText('Answer comments that mention @phoson-bot')).toBeChecked()
    // Without a repository there is nothing to watch.
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Pick at least one repository.')
    fireEvent.click(screen.getByLabelText('octo/web'))
    fireEvent.change(screen.getByLabelText('Base branches'), { target: { value: 'main, ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create task' }))

    await waitFor(() => expect(screen.getByText('PR reviews')).toBeInTheDocument())
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ trigger_kind: 'github', github_filter: filter })
    expect(screen.getByText('GitHub · octo/web')).toBeInTheDocument()
  })

  it('edits the filters of a GitHub task', async () => {
    const filter = { repositories: ['octo/web'], base_branches: [], labels: [], ignore_authors: [], include_drafts: false, ignore_bots: true, mentions: true }
    const task: DelegatedTask = { ...baseTask, id: 8, title: 'PR reviews', trigger_kind: 'github', status: 'listening', github_filter: filter }
    const fetchMock = mockServer({
      'GET /api/tasks': { status: 200, body: [task] },
      'GET /api/tasks/8': { status: 200, body: { ...task, executions: [] } },
      'GET /api/github': { status: 200, body: { app: { slug: 'phoson-bot' }, installations: [{ id: 9, suspended: false }], deliveries: [] } },
      'GET /api/github/installations/9/repositories': { status: 200, body: [{ full_name: 'octo/api', private: false, default_branch: 'main', html_url: '' }] },
      'PATCH /api/tasks/8': { status: 200, body: { ...task, github_filter: { ...filter, repositories: ['octo/api'], include_drafts: true } } },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    fireEvent.click(await screen.findByRole('button', { name: /PR reviews/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit filters' }))
    // A repository the app no longer reaches still shows, so it can be dropped.
    fireEvent.click(await screen.findByLabelText(/octo\/web/))
    fireEvent.click(screen.getByLabelText('octo/api'))
    fireEvent.click(screen.getByLabelText('Include draft pull requests'))
    fireEvent.click(screen.getByRole('button', { name: 'Save filters' }))

    await waitFor(() => expect(screen.getByText('GitHub · octo/api')).toBeInTheDocument())
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ github_filter: { ...filter, repositories: ['octo/api'], include_drafts: true } })
  })

  it('keeps the repositories of other accounts when one fails to load', async () => {
    const filter = { repositories: ['acme/site', 'octo/gone'], base_branches: [], labels: [], ignore_authors: [], include_drafts: false, ignore_bots: true, mentions: true }
    const task: DelegatedTask = { ...baseTask, id: 8, title: 'PR reviews', trigger_kind: 'github', status: 'listening', github_filter: filter }
    mockServer({
      'GET /api/tasks': { status: 200, body: [task] },
      'GET /api/tasks/8': { status: 200, body: { ...task, executions: [] } },
      'GET /api/github': { status: 200, body: { app: { slug: 'phoson-bot' }, installations: [{ id: 9, account_login: 'octo', suspended: false }, { id: 10, account_login: 'acme', suspended: false }], deliveries: [] } },
      'GET /api/github/installations/9/repositories': { status: 200, body: [{ full_name: 'octo/api', private: false, default_branch: 'main', html_url: '' }] },
      'GET /api/github/installations/10/repositories': { status: 502, body: { detail: 'GitHub is down' } },
    })
    renderAt('/tasks', '/tasks', <TasksPage />)
    fireEvent.click(await screen.findByRole('button', { name: /PR reviews/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit filters' }))
    expect(await screen.findByLabelText('octo/api')).toBeInTheDocument()
    expect(screen.getByText(/Could not load the repositories of acme/)).toBeInTheDocument()
    expect(screen.getByLabelText('acme/site (could not be checked)')).toBeChecked()
    expect(screen.getByLabelText('octo/gone (no longer reachable)')).toBeChecked()
  })

  it('shows an error and retries loading', async () => {
    let first = true
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/agents') return Response.json(team)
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
