import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderAt } from '@/test/render'
import { openSseResponse, sse, sseResponse } from '@/test/sse'
import { FileViewerPanel, FileViewerProvider } from '@/features/files/file-viewer'
import ChatPage from './ChatPage'

type Reply = Response | { status: number; body: unknown } | (() => Response)

/** Answers by "METHOD path", in order for repeated requests. Unlisted requests fail the test. */
function mockServer(overrides: Record<string, Reply | Reply[]>) {
  // The agent has a model unless a test says otherwise.
  const routes: Record<string, Reply | Reply[]> = {
    'GET /api/users/me/agent/model': { status: 200, body: { provider_connection_id: 1, provider_connection_name: 'My OpenAI', provider: 'openai', model: 'gpt-4.1-mini' } },
    ...overrides,
  }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`
    const entry = routes[key]
    const reply = Array.isArray(entry) ? (entry.length > 1 ? entry.shift() : entry[0]) : entry
    if (!reply) throw new Error(`Unexpected request: ${key}`)
    if (reply instanceof Response) return reply
    if (typeof reply === 'function') return reply()
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const at = '2026-11-29T15:00:00Z'
const userMessage = (id: number, content: string) => ({ id, conversation_id: 7, role: 'user', content, created_at: at })
const agentMessage = (id: number, content: string) => ({ id, conversation_id: 7, role: 'assistant', content, created_at: at })
const ok = (body: unknown) => ({ status: 200, body })

const renderChat = (path: string) => renderAt(path, '/chat/:threadId?', <ChatPage />)

const stored = () => JSON.parse(localStorage.getItem('phoson.conversations.1') ?? '[]') as { id: number; title: string }[]

function rememberConversation(title = 'Plan my week') {
  localStorage.setItem('phoson.conversations.1', JSON.stringify([{ id: 7, title, createdAt: at, updatedAt: at }]))
}

function typeAndSend(text: string) {
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
}

describe('LiveChat', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('starts a conversation and streams the agent reply into it', async () => {
    const fetchMock = mockServer({
      'POST /api/conversations': { status: 201, body: { id: 7, title: 'Plan my week', created_at: at } },
      'POST /api/conversations/7/messages': { status: 202, body: userMessage(11, 'Plan my week') },
      'GET /api/conversations/7/messages': [ok([userMessage(11, 'Plan my week')]), ok([userMessage(11, 'Plan my week'), agentMessage(12, 'Here is **your** plan.')])],
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'queued', attempts: 0 }),
      'GET /api/worker-tasks/5/events': () =>
        sseResponse(
          sse(1, 'attempt.started', { attempt: 1 }),
          sse(2, 'assistant.delta', { attempt: 1, content: 'Here is ' }),
          sse(3, 'assistant.delta', { attempt: 1, content: '**your** plan.' }),
          sse(4, 'assistant.completed', { attempt: 1, content: 'Here is **your** plan.' }),
        ),
    })
    renderChat('/chat')
    typeAndSend('Plan my week')

    expect(await screen.findByRole('heading', { name: 'Plan my week' })).toBeInTheDocument()
    expect(await screen.findByText('your')).toBeInTheDocument()
    expect(screen.getByText('your').tagName).toBe('STRONG')
    expect(stored()).toEqual([expect.objectContaining({ id: 7, title: 'Plan my week' })])
    const create = fetchMock.mock.calls.find(([input, init]) => init?.method === 'POST' && String(input) === '/api/conversations')
    expect(JSON.parse(create![1]!.body as string)).toEqual({ title: 'Plan my week' })
    // The reply is final: the composer is free again.
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Thanks' } })
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled()
  })

  it('keeps the reply in its row when it is saved, and anchors no earlier message', async () => {
    rememberConversation()
    const stream = openSseResponse()
    mockServer({
      'GET /api/conversations/7/messages': [ok([userMessage(9, 'Hello'), agentMessage(10, 'Hi!')]), ok([userMessage(9, 'Hello'), agentMessage(10, 'Hi!'), userMessage(11, 'Tell me a joke'), agentMessage(12, 'A joke.')])],
      'POST /api/conversations/7/messages': { status: 202, body: userMessage(11, 'Tell me a joke') },
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'queued', attempts: 0 }),
      'GET /api/worker-tasks/5/events': () => stream.response,
    })
    const { container } = renderChat('/chat/7')
    await screen.findByText('Hi!')
    typeAndSend('Tell me a joke')
    await act(async () => stream.push(sse(1, 'attempt.started', { attempt: 1 }) + sse(2, 'assistant.delta', { attempt: 1, content: 'A joke.' })))
    await screen.findByText('A joke.')
    const row = () => container.querySelector('[data-message-id="turn-3"]')
    const writing = row()

    await act(async () => {
      stream.push(sse(3, 'assistant.completed', { attempt: 1, content: 'A joke.' }))
      stream.close()
    })

    await waitFor(() => expect(container.querySelector('[aria-busy="true"]')).toBeNull())
    expect(row()).toBe(writing)
    expect([...container.querySelectorAll('[data-scroll-anchor="true"]')].map(item => item.getAttribute('data-message-id'))).toEqual(['turn-2'])
  })

  it('shows partial text while streaming and blocks sending until the reply finishes', async () => {
    rememberConversation()
    const stream = openSseResponse()
    mockServer({
      'GET /api/conversations/7/messages': [ok([agentMessage(10, 'Hi!')]), ok([agentMessage(10, 'Hi!'), userMessage(11, 'Tell me a joke'), agentMessage(12, 'Why did the cat sit on the laptop?')])],
      'POST /api/conversations/7/messages': { status: 202, body: userMessage(11, 'Tell me a joke') },
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'queued', attempts: 0 }),
      'GET /api/worker-tasks/5/events': stream.response,
    })
    renderChat('/chat/7')
    await screen.findByText('Hi!')
    typeAndSend('Tell me a joke')
    expect(await screen.findByText('Tell me a joke')).toBeInTheDocument()

    await act(async () => stream.push(sse(1, 'attempt.started', { attempt: 1 })))
    expect(await screen.findByRole('status')).toHaveTextContent(/^Thinking/)
    await act(async () => stream.push(sse(2, 'assistant.delta', { attempt: 1, content: 'Why did the cat' })))
    expect(await screen.findByText(/Why did the cat/)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Writing…')

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Another one' } })
    // While the agent answers, Stop takes the place of Send.
    expect(screen.queryByRole('button', { name: 'Send message' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Stop reply' })).toBeEnabled()
    expect(screen.getByText(/wait for the reply to finish/i)).toBeInTheDocument()

    await act(async () => {
      stream.push(sse(3, 'assistant.completed', { attempt: 1, content: 'Why did the cat sit on the laptop?' }))
      stream.close()
    })
    expect(await screen.findByText('Why did the cat sit on the laptop?')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled())
  })

  it('stops a reply where it is and keeps what it did and wrote', async () => {
    rememberConversation()
    const stream = openSseResponse()
    const stoppedReply = {
      ...agentMessage(12, 'Once upon'),
      stopped: true,
      parts: [
        { kind: 'tool', tool: { callId: 'c1', tool: 'sandbox_exec', status: 'failed', args: '{"command":["ls","-la"]}', error: 'Tool execution cancelled by user.' } },
        { kind: 'text', text: 'Once upon' },
      ],
    }
    const fetchMock = mockServer({
      'GET /api/conversations/7/messages': [ok([userMessage(11, 'Write a long essay')]), ok([userMessage(11, 'Write a long essay'), stoppedReply])],
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'running', attempts: 1 }),
      'GET /api/worker-tasks/5/events': stream.response,
      'POST /api/worker-tasks/5/cancel': ok({ id: 5, status: 'cancelling' }),
    })
    renderChat('/chat/7')
    await act(async () => stream.push(sse(1, 'assistant.delta', { attempt: 1, content: 'Once upon' })))
    expect(await screen.findByText(/Once upon/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Stop reply' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => init?.method === 'POST' && String(input) === '/api/worker-tasks/5/cancel')).toBe(true))
    await act(async () => {
      stream.push(sse(2, 'task.cancelled', { attempt: 1, was_running: true }))
      stream.close()
    })

    // The reply stays, marked as stopped, with the tool call it had started.
    expect(await screen.findByText('Stopped')).toBeInTheDocument()
    expect(screen.getByText('Once upon')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /1 tool used/ }))
    expect(screen.getByText('· ls -la')).toBeInTheDocument()
    expect(screen.queryByText('You stopped this reply. Send a message to continue.')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Shorter, please' } })
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled()
  })

  it('pauses for an approval, sends the decision, and continues the same reply', async () => {
    rememberConversation()
    const stream = openSseResponse()
    const fetchMock = mockServer({
      'GET /api/conversations/7/messages': [ok([userMessage(11, 'Clean the build')]), ok([userMessage(11, 'Clean the build'), agentMessage(12, 'Cleaning up. Done.')])],
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'running', attempts: 1 }),
      'GET /api/worker-tasks/5/events': stream.response,
      'POST /api/approvals/4/decision': ok({ id: 4, status: 'approved' }),
    })
    renderChat('/chat/7')
    await act(async () => {
      stream.push(sse(1, 'attempt.started', { attempt: 1 }))
      stream.push(sse(2, 'assistant.delta', { attempt: 1, content: 'Cleaning up. ' }))
      stream.push(sse(3, 'approval.requested', { attempt: 1, approval_id: 4, tool: 'sandbox_exec', call_id: 'c1', args: '{"command":["rm","-rf","build"]}' }))
    })
    const card = await screen.findByRole('group', { name: 'Approval request' })
    expect(within(card).getByText('rm -rf build')).toBeInTheDocument()
    expect(screen.getByText(/waiting for your approval above/i)).toBeInTheDocument()

    fireEvent.click(within(card).getByRole('button', { name: 'Approve' }))
    expect(await within(card).findByText('You approved this')).toBeInTheDocument()
    const decision = fetchMock.mock.calls.find(([input]) => String(input) === '/api/approvals/4/decision')
    expect(JSON.parse(decision![1]!.body as string)).toEqual({ decision: 'approve' })

    await act(async () => {
      stream.push(sse(4, 'approval.decided', { attempt: 1, approval_id: 4, approved: true }))
      stream.push(sse(5, 'attempt.resumed', { attempt: 1 }))
      stream.push(sse(6, 'tool.started', { attempt: 1, tool: 'sandbox_exec', call_id: 'c1', index: 0, args: '{"command":["rm","-rf","build"]}' }))
      stream.push(sse(7, 'tool.completed', { attempt: 1, tool: 'sandbox_exec', call_id: 'c1', index: 0, success: true, duration_ms: 20, result: '{"stdout":"","stderr":"","returncode":0}' }))
      stream.push(sse(8, 'assistant.delta', { attempt: 1, content: 'Done.' }))
    })
    // The text from before the pause is still there: the reply continued rather than restarting.
    expect(await screen.findByText(/Cleaning up/)).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: /1 tool used/ }))
    expect(screen.getByText('· rm -rf build')).toBeInTheDocument()
    await act(async () => {
      stream.push(sse(9, 'assistant.completed', { attempt: 1, content: 'Cleaning up. Done.' }))
      stream.close()
    })
    // The finished reply keeps the order: text, the approved command, then the rest.
    await waitFor(() => expect(screen.queryByText(/waiting for your approval above/i)).not.toBeInTheDocument())
    expect(screen.getByText('Done.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send message' })).toBeInTheDocument()
  })

  it('says a reply was stopped before it started', async () => {
    rememberConversation()
    const stream = openSseResponse()
    mockServer({
      'GET /api/conversations/7/messages': ok([userMessage(11, 'Write a long essay')]),
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'queued', attempts: 0 }),
      'GET /api/worker-tasks/5/events': stream.response,
      'POST /api/worker-tasks/5/cancel': ok({ id: 5, status: 'cancelled' }),
    })
    renderChat('/chat/7')
    fireEvent.click(await screen.findByRole('button', { name: 'Stop reply' }))
    await act(async () => {
      stream.push(sse(1, 'task.cancelled', { attempt: 0, was_running: false }))
      stream.close()
    })
    expect(await screen.findByText('You stopped this reply. Send a message to continue.')).toBeInTheDocument()
  })

  it('shows the tool calls of earlier replies after a reload', async () => {
    rememberConversation()
    mockServer({
      'GET /api/conversations/7/messages': ok([
        userMessage(11, 'List the files'),
        { ...agentMessage(12, 'There are two.'), parts: [
          { kind: 'tool', tool: { callId: 'c1', tool: 'sandbox_exec', status: 'completed', args: '{"command":["ls","-la"]}', result: '{"stdout":"a b","stderr":"","returncode":0}' } },
          { kind: 'text', text: 'There are two.' },
        ] },
      ]),
    })
    renderChat('/chat/7')
    expect(await screen.findByText('There are two.')).toBeInTheDocument()
    // Earlier calls come back folded; a click shows them.
    const tools = screen.getByRole('button', { name: /1 tool used/ })
    expect(tools).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(tools)
    expect(screen.getByText('· ls -la')).toBeInTheDocument()
    expect(screen.queryByText('Stopped')).not.toBeInTheDocument()
  })

  it('opens the version of a file each reply shared', async () => {
    rememberConversation()
    const report = (id: number) => ({ id, filename: 'report.txt', mime_type: 'text/plain', size_bytes: 3, source_path: 'report.txt' })
    const fetchMock = mockServer({
      'GET /api/conversations/7/messages': ok([
        userMessage(11, 'Report'),
        { ...agentMessage(12, 'See [first](report.txt)'), attachments: [report(951)] },
        userMessage(13, 'Again'),
        { ...agentMessage(14, 'See [second](report.txt)'), attachments: [report(952)] },
        userMessage(15, 'Which one?'),
        agentMessage(16, 'The [latest](report.txt)'),
      ]),
      'GET /api/users/me/attachments/951': () => new Response('one'),
      'GET /api/users/me/attachments/952': () => new Response('two'),
    })
    renderAt('/chat/7', '/chat/:threadId?', <FileViewerProvider><ChatPage /><FileViewerPanel /></FileViewerProvider>)
    const opened = () => fetchMock.mock.calls.map(([url]) => String(url)).filter(url => url.includes('attachments'))
    fireEvent.click(await screen.findByRole('button', { name: 'first' }))
    await waitFor(() => expect(opened()).toEqual(['/api/users/me/attachments/951']))
    fireEvent.click(screen.getByRole('button', { name: 'latest' }))
    await waitFor(() => expect(opened().at(-1)).toBe('/api/users/me/attachments/952'))
  })

  it('shows what each reply used, with the detail a click away', async () => {
    rememberConversation()
    const usage = { calls: 2, input_tokens: 1200, output_tokens: 400, cache_read_tokens: 500, cache_write_tokens: 0, tokens: 2100, cost_usd: 0.0125, unpriced_calls: 0, model: 'anthropic/claude-sonnet-4-6', billing: 'api' }
    mockServer({
      'GET /api/conversations/7/messages': ok([userMessage(11, 'Hi'), { ...agentMessage(12, 'Hello!'), usage }]),
    })
    renderChat('/chat/7')
    const chip = await screen.findByRole('button', { name: 'Usage: 2.1k tokens, $0.0125' })
    fireEvent.click(chip)
    expect(await screen.findByText('Usage of this reply')).toBeInTheDocument()
    expect(screen.getByText('claude-sonnet-4-6')).toBeInTheDocument()
    expect(screen.getByText('Pay per token')).toBeInTheDocument()
  })

  it('says a reply was stopped when reopening its conversation', async () => {
    rememberConversation()
    mockServer({
      'GET /api/conversations/7/messages': ok([userMessage(11, 'Write a long essay')]),
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'cancelled', attempts: 1 }),
    })
    renderChat('/chat/7')
    expect(await screen.findByText('You stopped this reply. Send a message to continue.')).toBeInTheDocument()
  })

  it('clears the partial text when an attempt fails and the task retries', async () => {
    rememberConversation()
    const stream = openSseResponse()
    mockServer({
      'GET /api/conversations/7/messages': ok([userMessage(11, 'Hello')]),
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'running', attempts: 1 }),
      'GET /api/worker-tasks/5/events': stream.response,
    })
    renderChat('/chat/7')
    await act(async () => {
      stream.push(sse(1, 'attempt.started', { attempt: 1 }))
      stream.push(sse(2, 'assistant.delta', { attempt: 1, content: 'Half an ans' }))
    })
    expect(await screen.findByText('Half an ans')).toBeInTheDocument()
    await act(async () => stream.push(sse(3, 'attempt.failed', { attempt: 1 })))
    expect(await screen.findByRole('status')).toHaveTextContent('Attempt 1 failed. Retrying…')
    expect(screen.queryByText('Half an ans')).not.toBeInTheDocument()
    await act(async () => stream.push(sse(4, 'attempt.started', { attempt: 2 })))
    expect(await screen.findByRole('status')).toHaveTextContent(/Thinking \(attempt 2 of 3\)/)
  })

  it('resumes a reply in progress when the conversation is opened', async () => {
    rememberConversation()
    mockServer({
      'GET /api/conversations/7/messages': [ok([userMessage(11, 'Hello')]), ok([userMessage(11, 'Hello'), agentMessage(12, 'Hello there')])],
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'running', attempts: 1 }),
      // Replayed from the first stored event.
      'GET /api/worker-tasks/5/events': () => sseResponse(sse(1, 'attempt.started', { attempt: 1 }), sse(2, 'assistant.delta', { attempt: 1, content: 'Hello there' }), sse(3, 'assistant.completed', { attempt: 1, content: 'Hello there' })),
    })
    renderChat('/chat/7')
    // Wait for the final message, not the streamed partial text it replaces.
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
    expect(screen.getByText('Hello there')).toBeInTheDocument()
  })

  it('explains a reply that failed for good', async () => {
    rememberConversation()
    mockServer({
      'GET /api/conversations/7/messages': ok([userMessage(11, 'Hello')]),
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'queued', attempts: 2 }),
      'GET /api/worker-tasks/5/events': () => sseResponse(sse(1, 'attempt.started', { attempt: 3 }), sse(2, 'task.failed', { attempt: 3 })),
    })
    renderChat('/chat/7')
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not answer after 3 attempts/i)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Try again' } })
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled()
  })

  it('keeps what a reply did when it failed after using tools', async () => {
    rememberConversation()
    const kept = {
      ...agentMessage(12, 'Two files read, now'),
      failure: 'Provider timed out',
      parts: [
        { kind: 'tool', tool: { callId: 'c1', tool: 'read_file', status: 'completed', args: '{"path":"a.txt"}', result: 'hi' } },
        { kind: 'text', text: 'Two files read, now' },
      ],
    }
    mockServer({
      'GET /api/conversations/7/messages': [ok([userMessage(11, 'Hello')]), ok([userMessage(11, 'Hello'), kept])],
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'running', attempts: 1 }),
      'GET /api/worker-tasks/5/events': () => sseResponse(
        sse(1, 'attempt.started', { attempt: 1 }),
        sse(2, 'task.failed', { attempt: 1, reason: 'stopped_after_tools', detail: 'Provider timed out' }),
      ),
    })
    renderChat('/chat/7')
    expect(await screen.findByText('Two files read, now')).toBeInTheDocument()
    // One error, under the reply it belongs to.
    const [alert] = screen.getAllByRole('alert')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(alert).toHaveTextContent(/failed after using tools.*Provider timed out/i)
  })

  it('keeps the message in the box when another reply is still pending', async () => {
    rememberConversation()
    mockServer({
      'GET /api/conversations/7/messages': ok([agentMessage(10, 'Hi!')]),
      'POST /api/conversations/7/messages': { status: 409, body: { detail: 'Conversation already has a pending response' } },
    })
    renderChat('/chat/7')
    await screen.findByText('Hi!')
    typeAndSend('Are you there?')
    expect(await screen.findByRole('alert')).toHaveTextContent(/still answering your previous message/i)
    expect(screen.queryByText('Are you there?', { selector: '.chat-bubble-user' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toHaveValue('Are you there?')
  })

  it('says when no worker has picked the reply up', async () => {
    rememberConversation()
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    mockServer({
      'GET /api/conversations/7/messages': ok([userMessage(11, 'Hello')]),
      'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'queued', attempts: 0 }),
      'GET /api/worker-tasks/5/events': openSseResponse().response,
    })
    renderChat('/chat/7')
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Waiting for the agent/), { timeout: 3000 })
    await act(async () => vi.advanceTimersByTime(21_000))
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/check that the agent worker is running/i), { timeout: 3000 })
  })

  it('forgets conversations the server does not know', async () => {
    rememberConversation()
    mockServer({ 'GET /api/conversations/7/messages': { status: 404, body: { detail: 'Conversation not found' } } })
    renderChat('/chat/7')
    expect(await screen.findByText('Conversation not found')).toBeInTheDocument()
    expect(stored()).toEqual([])
  })

  it('asks for a model before chatting when the agent has none', async () => {
    mockServer({ 'GET /api/users/me/agent/model': { status: 404, body: { detail: 'Agent model is not configured' } } })
    renderChat('/chat')
    expect(await screen.findByText(/your agent has no model yet/i)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Hello' } })
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled()
    expect(screen.getByText('Choose a model for your agent first.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Choose a model' })).toBeInTheDocument()
  })

  describe('tool calls', () => {
    const lsArgs = '{"command":["ls","-la"]}'
    const lsResult = JSON.stringify({ stdout: Array.from({ length: 9 }, (_, i) => `file-${i}`).join('\n'), stderr: '', returncode: 0 })

    it('streams composing, running and finished calls in order with the text', async () => {
      rememberConversation()
      const stream = openSseResponse()
      mockServer({
        'GET /api/conversations/7/messages': [ok([userMessage(11, 'List my files')]), ok([userMessage(11, 'List my files'), agentMessage(12, 'Here are your files.')])],
        'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'running', attempts: 1 }),
        'GET /api/worker-tasks/5/events': stream.response,
      })
      renderChat('/chat/7')
      await act(async () => {
        stream.push(sse(1, 'attempt.started', { attempt: 1 }))
        stream.push(sse(2, 'tool.composing', { index: 0, tool: '', attempt: 1 }))
      })
      expect(await screen.findByText('preparing a tool call')).toBeInTheDocument()

      await act(async () => stream.push(sse(3, 'tool.started', { tool: 'sandbox_exec', call_id: 'c1', index: 0, args: lsArgs, args_truncated: false, attempt: 1 })))
      expect(await screen.findByText('running command')).toBeInTheDocument()
      expect(screen.getByRole('status')).toHaveTextContent(/^Working/)
      // Folded while the agent works: one line counting calls by tool and naming the one in progress.
      const group = screen.getByRole('button', { name: /Using tools/ })
      expect(group).toHaveAttribute('aria-expanded', 'false')
      expect(group).toHaveTextContent('command ×1')
      expect(within(group).getByText('ls -la')).toBeInTheDocument()
      expect(screen.queryByText('preparing a tool call')).not.toBeInTheDocument()

      await act(async () => {
        stream.push(sse(4, 'tool.completed', { tool: 'sandbox_exec', call_id: 'c1', index: 0, success: true, duration_ms: 412, result: lsResult, attempt: 1 }))
        stream.push(sse(5, 'assistant.delta', { attempt: 1, content: 'Here are your files.' }))
      })
      expect(await screen.findByText('· 412ms')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /1 tool used/ })).toHaveTextContent('command ×1')
      // Text is arriving: no visible indicator, only the announcement.
      expect(screen.getByRole('status')).toHaveClass('sr-only')

      await act(async () => {
        stream.push(sse(6, 'assistant.completed', { attempt: 1, content: 'Here are your files.' }))
        stream.close()
      })
      // The call stays with the finished reply, and expands to its output.
      await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
      fireEvent.click(screen.getByRole('button', { name: /1 tool used/ }))
      fireEvent.click(screen.getByRole('button', { name: /running command/ }))
      expect(screen.getByText(/file-0/)).toBeInTheDocument()
      expect(screen.queryByText(/file-8/)).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '… +3 more lines' }))
      expect(screen.getByText(/file-8/)).toBeInTheDocument()
      expect(screen.getByText('exit 0')).toBeInTheDocument()
    })

    it('heads finished calls with a summary while keeping each call and its failure visible', async () => {
      rememberConversation()
      mockServer({
        'GET /api/conversations/7/messages': [ok([userMessage(11, 'Check the sandbox')]), ok([userMessage(11, 'Check the sandbox'), agentMessage(12, 'Checked.')])],
        'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'running', attempts: 1 }),
        'GET /api/worker-tasks/5/events': () =>
          sseResponse(
            sse(1, 'attempt.started', { attempt: 1 }),
            sse(2, 'tool.started', { tool: 'sandbox_exec', call_id: 'c1', index: 0, args: '{"command":["nproc"]}', attempt: 1 }),
            sse(3, 'tool.completed', { tool: 'sandbox_exec', call_id: 'c1', success: true, duration_ms: 300, result: '{"stdout":"10","stderr":"","returncode":0}', attempt: 1 }),
            sse(4, 'tool.started', { tool: 'sandbox_exec', call_id: 'c2', index: 1, args: '{"command":["free","-h"]}', attempt: 1 }),
            sse(5, 'tool.completed', { tool: 'sandbox_exec', call_id: 'c2', success: false, duration_ms: 900, error: 'Sandbox request failed: free not found', attempt: 1 }),
            sse(6, 'assistant.delta', { attempt: 1, content: 'Checked.' }),
            sse(7, 'assistant.completed', { attempt: 1, content: 'Checked.' }),
          ),
      })
      renderChat('/chat/7')
      const summary = await screen.findByRole('button', { name: /2 tools used/ })
      expect(summary).toHaveTextContent('command ×2')
      expect(summary).toHaveTextContent('✗ 1 error')
      expect(summary).toHaveTextContent('1.2s')
      // Folded by default; a click shows each call and its failure.
      expect(summary).toHaveAttribute('aria-expanded', 'false')
      expect(screen.queryByText('· free -h')).not.toBeInTheDocument()
      fireEvent.click(summary)
      expect(screen.getByText('Sandbox request failed: free not found')).toBeInTheDocument()
      expect(screen.getByText('· free -h')).toBeInTheDocument()
    })

    it('clears tool activity when an attempt fails and a new one starts', async () => {
      rememberConversation()
      const stream = openSseResponse()
      mockServer({
        'GET /api/conversations/7/messages': ok([userMessage(11, 'Hello')]),
        'GET /api/conversations/7/messages/11/task': ok({ id: 5, status: 'running', attempts: 1 }),
        'GET /api/worker-tasks/5/events': stream.response,
      })
      renderChat('/chat/7')
      await act(async () => {
        stream.push(sse(1, 'attempt.started', { attempt: 1 }))
        stream.push(sse(2, 'tool.started', { tool: 'sandbox_exec', call_id: 'c1', index: 0, args: '{"command":["ls"]}', attempt: 1 }))
      })
      expect(await screen.findByText('running command')).toBeInTheDocument()
      await act(async () => stream.push(sse(3, 'attempt.failed', { attempt: 1 })))
      await waitFor(() => expect(screen.queryByText('running command')).not.toBeInTheDocument())
    })
  })
})
