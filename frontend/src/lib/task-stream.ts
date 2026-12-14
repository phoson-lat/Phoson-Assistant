import { ApiError, openTaskEvents } from '@/lib/api'
import { createSseParser } from '@/lib/sse'

/*
 * Follows an agent task through GET /api/tasks/{id}/events. Events are stored by
 * the server, so a dropped connection resumes from the last processed event with
 * Last-Event-ID and nothing is lost or repeated.
 */

export type TaskEvent =
  | { type: 'attempt.started'; attempt: number }
  | { type: 'assistant.delta'; attempt: number; content: string }
  | { type: 'assistant.completed'; attempt: number; content: string }
  | { type: 'attempt.failed'; attempt: number }
  | { type: 'task.failed'; attempt: number; reason?: string }
  | { type: 'task.cancelled'; attempt: number; reason?: string }
  /** The model is still generating a tool call; `index` identifies it within the model turn. */
  | { type: 'tool.composing'; attempt: number; tool: string; index: number }
  | { type: 'tool.started'; attempt: number; tool: string; callId: string; index?: number; label?: string; args?: string; argsTruncated?: boolean; path?: string }
  | {
      type: 'tool.completed'
      attempt: number
      tool: string
      callId: string
      success: boolean
      index?: number
      label?: string
      durationMs?: number
      result?: string
      resultTruncated?: boolean
      error?: string
    }

export type TaskOutcome =
  | { status: 'completed'; content: string }
  | { status: 'failed'; reason?: string }
  | { status: 'cancelled'; reason?: string }

const KNOWN = new Set([
  'attempt.started', 'assistant.delta', 'assistant.completed', 'attempt.failed', 'task.failed', 'task.cancelled',
  'tool.composing', 'tool.started', 'tool.completed',
])

/** Waits before reconnecting; consecutive failures without new events back off up to the last delay. */
const RECONNECT_DELAYS = [500, 1000, 2000, 4000, 8000]

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      },
      { once: true },
    )
  })
}

function optional<T extends 'string' | 'number'>(value: unknown, kind: T): (T extends 'string' ? string : number) | undefined {
  return typeof value === kind ? (value as T extends 'string' ? string : number) : undefined
}

function parseEvent(type: string, data: string): TaskEvent | null {
  if (!KNOWN.has(type)) return null
  try {
    const payload = JSON.parse(data) as Record<string, unknown>
    const attempt = typeof payload.attempt === 'number' ? payload.attempt : 0
    const content = typeof payload.content === 'string' ? payload.content : ''
    const reason = typeof payload.reason === 'string' ? payload.reason : undefined
    if (type === 'assistant.delta' || type === 'assistant.completed') return { type, attempt, content }
    if (type === 'task.failed' || type === 'task.cancelled') return { type, attempt, reason }
    if (type === 'tool.composing') {
      if (typeof payload.tool !== 'string' || typeof payload.index !== 'number') return null
      return { type, attempt, tool: payload.tool, index: payload.index }
    }
    if (type === 'tool.started' || type === 'tool.completed') {
      if (typeof payload.tool !== 'string' || typeof payload.call_id !== 'string') return null
      const common = {
        attempt,
        tool: payload.tool,
        callId: payload.call_id,
        index: optional(payload.index, 'number'),
        label: optional(payload.label, 'string'),
      }
      if (type === 'tool.started') {
        return { type, ...common, args: optional(payload.args, 'string'), argsTruncated: payload.args_truncated === true, path: optional(payload.path, 'string') }
      }
      if (typeof payload.success !== 'boolean') return null
      return {
        type,
        ...common,
        success: payload.success,
        durationMs: optional(payload.duration_ms, 'number'),
        result: optional(payload.result, 'string'),
        resultTruncated: payload.result_truncated === true,
        error: optional(payload.error, 'string'),
      }
    }
    return { type: type as 'attempt.started' | 'attempt.failed', attempt }
  } catch {
    return null
  }
}

/**
 * Streams the task's events to `onEvent` until it completes or fails.
 * Rejects on abort, on a permanent error (401, 404), or after repeated
 * connection failures without progress.
 */
export async function followTask(taskId: number, onEvent: (event: TaskEvent) => void, signal: AbortSignal, delays = RECONNECT_DELAYS): Promise<TaskOutcome> {
  let lastEventId: string | undefined
  let failures = 0

  for (;;) {
    let outcome: TaskOutcome | null = null
    try {
      const response = await openTaskEvents(taskId, lastEventId, signal)
      if (!response.body) throw new ApiError(0, 'This browser cannot read streamed replies.')
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
      const parser = createSseParser(message => {
        lastEventId = message.id ?? lastEventId
        const event = parseEvent(message.event, message.data)
        if (!event) return
        // Any event is progress, so a later drop starts its backoff from the beginning.
        failures = 0
        onEvent(event)
        if (event.type === 'assistant.completed') outcome = { status: 'completed', content: event.content }
        if (event.type === 'task.failed') outcome = { status: 'failed', reason: event.reason }
        if (event.type === 'task.cancelled') outcome = { status: 'cancelled', reason: event.reason }
      })
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        parser.feed(value)
        if (outcome) {
          await reader.cancel().catch(() => {})
          break
        }
      }
      if (outcome) return outcome
      // The stream ended without a final event: reconnect and resume.
    } catch (error) {
      if (signal.aborted) throw error
      // Not found or signed out will not fix itself by retrying.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error
    }
    failures += 1
    if (failures > delays.length) throw new ApiError(0, 'Lost the connection to the agent. Reload to check for the reply.')
    await sleep(delays[failures - 1], signal)
  }
}
