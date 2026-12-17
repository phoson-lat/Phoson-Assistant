import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from './api'
import { describeFailure, followTask, type TaskEvent } from './task-stream'
import { sse, sseResponse } from '@/test/sse'

const headerOf = (init: RequestInit | undefined, name: string) => (init?.headers as Record<string, string> | undefined)?.[name]

describe('followTask', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('streams events until the reply completes', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => sseResponse(sse(1, 'attempt.started', { attempt: 1 }), sse(2, 'assistant.delta', { attempt: 1, content: 'Hel' }), sse(3, 'assistant.delta', { attempt: 1, content: 'lo' }), sse(4, 'assistant.completed', { attempt: 1, content: 'Hello' }))),
    )
    const events: TaskEvent[] = []
    const outcome = await followTask(7, event => events.push(event), new AbortController().signal, [0])
    expect(outcome).toEqual({ status: 'completed', content: 'Hello' })
    expect(events.map(event => event.type)).toEqual(['attempt.started', 'assistant.delta', 'assistant.delta', 'assistant.completed'])
  })

  it('reconnects after a drop and resumes from the last event', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(sseResponse(sse(1, 'attempt.started', { attempt: 1 }), sse(2, 'assistant.delta', { attempt: 1, content: 'Hel' })))
      .mockRejectedValueOnce(new TypeError('network down'))
      .mockResolvedValueOnce(sseResponse(sse(3, 'assistant.delta', { attempt: 1, content: 'lo' }), sse(4, 'assistant.completed', { attempt: 1, content: 'Hello' })))
    vi.stubGlobal('fetch', fetchMock)
    const deltas: string[] = []
    const outcome = await followTask(7, event => event.type === 'assistant.delta' && deltas.push(event.content), new AbortController().signal, [0, 0])
    expect(outcome.status).toBe('completed')
    expect(deltas.join('')).toBe('Hello')
    expect(headerOf(fetchMock.mock.calls[0][1], 'Last-Event-ID')).toBeUndefined()
    expect(headerOf(fetchMock.mock.calls[2][1], 'Last-Event-ID')).toBe('2')
    expect(String(fetchMock.mock.calls[2][0])).toBe('/api/worker-tasks/7/events')
  })

  it('reports a failed task', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(sse(1, 'attempt.started', { attempt: 1 }), sse(2, 'attempt.failed', { attempt: 1 }), sse(3, 'task.failed', { attempt: 3, reason: 'lease_expired' }))))
    expect(await followTask(7, () => {}, new AbortController().signal, [0])).toEqual({ status: 'failed', reason: 'lease_expired' })
  })

  it('passes on the failure detail', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(sse(1, 'task.failed', { attempt: 1, reason: 'stopped_after_tools', detail: 'upstream error' }))))
    const outcome = await followTask(7, () => {}, new AbortController().signal, [0])
    expect(outcome).toEqual({ status: 'failed', reason: 'stopped_after_tools', detail: 'upstream error' })
  })

  it('does not retry a task that does not exist', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ detail: 'Task not found' }), { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(followTask(7, () => {}, new AbortController().signal, [0, 0])).rejects.toBeInstanceOf(ApiError)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('gives up after repeated failures without progress', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('network down')
    })
    vi.stubGlobal('fetch', fetchMock)
    await expect(followTask(7, () => {}, new AbortController().signal, [0, 0])).rejects.toThrow(/lost the connection/i)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('stops when aborted', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse(': keep-alive\n\n')))
    const controller = new AbortController()
    const pending = followTask(7, () => {}, controller.signal, [10_000])
    await new Promise(resolve => setTimeout(resolve, 10))
    controller.abort()
    await expect(pending).rejects.toThrow()
  })

  it('parses tool events with their details in camelCase', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        sseResponse(
          sse(1, 'attempt.started', { attempt: 1 }),
          sse(2, 'tool.composing', { index: 0, tool: '', attempt: 1 }),
          sse(3, 'tool.started', { tool: 'sandbox_exec', call_id: 'c1', index: 0, label: 'Listing files', args: '{"command":["ls"]}', args_truncated: false, attempt: 1 }),
          sse(4, 'tool.completed', { tool: 'sandbox_exec', call_id: 'c1', index: 0, success: false, duration_ms: 1830, result: '{"stdout":""}', result_truncated: true, error: 'Sandbox request failed', attempt: 1 }),
          sse(5, 'assistant.completed', { attempt: 1, content: 'Done' }),
        ),
      ),
    )
    const events: TaskEvent[] = []
    await followTask(7, event => events.push(event), new AbortController().signal, [0])
    expect(events[1]).toEqual({ type: 'tool.composing', attempt: 1, index: 0, tool: '' })
    expect(events[2]).toMatchObject({ type: 'tool.started', callId: 'c1', index: 0, label: 'Listing files', args: '{"command":["ls"]}', argsTruncated: false })
    expect(events[3]).toMatchObject({ type: 'tool.completed', callId: 'c1', success: false, durationMs: 1830, result: '{"stdout":""}', resultTruncated: true, error: 'Sandbox request failed' })
  })
})

describe('describeFailure', () => {
  it('explains each failure reason and adds the last error', () => {
    expect(describeFailure()).toMatch(/could not answer after 3 attempts/)
    expect(describeFailure('lease_expired')).toMatch(/stopped responding/)
    expect(describeFailure('timeout')).toMatch(/timed out after 3 attempts/)
    expect(describeFailure('stopped_after_tools', 'upstream error')).toBe(
      'The agent failed after using tools. It was not retried so its actions are not repeated. Check what it did, then send your message again if needed. Last error: upstream error',
    )
    expect(describeFailure('interrupted_after_tools')).toMatch(/interrupted after using tools/)
  })
})
