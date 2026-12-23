import { ApiError, openTaskEvents, type Attachment } from '@/lib/api'
import { createSseParser } from '@/lib/sse'

/*
 * Follows a worker task through GET /api/worker-tasks/{id}/events. Events are stored by
 * the server, so a dropped connection resumes from the last processed event with
 * Last-Event-ID and nothing is lost or repeated.
 */

export type TaskEvent =
  | { type: 'attempt.started'; attempt: number }
  /** The run continues its attempt after the user decided on an approval. */
  | { type: 'attempt.resumed'; attempt: number }
  /** The run paused until the user approves or rejects this tool call. */
  | { type: 'approval.requested'; attempt: number; approvalId: number; tool: string; callId: string; args?: string; argsTruncated?: boolean }
  | { type: 'approval.decided'; attempt: number; approvalId: number; approved: boolean; answered?: boolean }
  | { type: 'assistant.delta'; attempt: number; content: string }
  | { type: 'assistant.completed'; attempt: number; content: string }
  | { type: 'attempt.failed'; attempt: number }
  /** `reason` is a code from the worker; `detail` is a short, redacted error message. */
  | { type: 'task.failed'; attempt: number; reason?: string; detail?: string }
  /** The user stopped the run. */
  | { type: 'task.cancelled'; attempt: number }
  /** The model is still generating a tool call; `index` identifies it within the model turn. */
  | { type: 'tool.composing'; attempt: number; tool: string; index: number }
  | { type: 'tool.started'; attempt: number; tool: string; callId: string; index?: number; label?: string; args?: string; argsTruncated?: boolean }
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
      /** Files the call shared with the user (view_image, send_file). */
      files?: Attachment[]
    }

export type TaskOutcome = { status: 'completed'; content: string } | { status: 'failed'; reason?: string; detail?: string } | { status: 'cancelled' }

const MAX_ATTEMPTS = 3

/** What a failed run means for the user, from the worker's failure reason code and error detail. */
export function describeFailure(reason?: string, detail?: string) {
  // The user paused the agents or set a limit: the detail says which, and nothing else failed.
  if (reason === 'blocked' && detail) return detail
  const notRepeated = 'It was not retried so its actions are not repeated. Check what it did, then send your message again if needed.'
  const message =
    reason === 'lease_expired' ? 'The agent stopped responding before finishing. Send your message again to retry.'
    : reason === 'stopped_after_tools' ? `The agent failed after using tools. ${notRepeated}`
    : reason === 'interrupted_after_tools' ? `The agent was interrupted after using tools. ${notRepeated}`
    : reason === 'timeout' ? `The agent timed out after ${MAX_ATTEMPTS} attempts. Send your message again to retry.`
    : `The agent could not answer after ${MAX_ATTEMPTS} attempts. Send your message again to retry.`
  return detail ? `${message} Last error: ${detail}` : message
}

const KNOWN = new Set(['attempt.started', 'attempt.resumed', 'approval.requested', 'approval.decided', 'assistant.delta', 'assistant.completed', 'attempt.failed', 'task.failed', 'task.cancelled', 'tool.composing', 'tool.started', 'tool.completed'])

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

function sharedFiles(value: unknown): Attachment[] | undefined {
  if (!Array.isArray(value)) return undefined
  const files = value.filter(
    (item): item is Attachment =>
      typeof item === 'object' && item !== null && typeof item.id === 'number' && typeof item.filename === 'string' && typeof item.mime_type === 'string' && typeof item.size_bytes === 'number',
  )
  return files.length > 0 ? files : undefined
}

function parseEvent(type: string, data: string): TaskEvent | null {
  if (!KNOWN.has(type)) return null
  try {
    const payload = JSON.parse(data) as Record<string, unknown>
    const attempt = typeof payload.attempt === 'number' ? payload.attempt : 0
    const content = typeof payload.content === 'string' ? payload.content : ''
    const reason = typeof payload.reason === 'string' ? payload.reason : undefined
    const detail = typeof payload.detail === 'string' && payload.detail ? payload.detail : undefined
    if (type === 'assistant.delta' || type === 'assistant.completed') return { type, attempt, content }
    if (type === 'task.failed') return { type, attempt, reason, detail }
    if (type === 'task.cancelled') return { type, attempt }
    if (type === 'approval.requested') {
      if (typeof payload.approval_id !== 'number' || typeof payload.tool !== 'string' || typeof payload.call_id !== 'string') return null
      return {
        type,
        attempt,
        approvalId: payload.approval_id,
        tool: payload.tool,
        callId: payload.call_id,
        args: optional(payload.args, 'string'),
        argsTruncated: payload.args_truncated === true,
      }
    }
    if (type === 'approval.decided') {
      if (typeof payload.approval_id !== 'number' || typeof payload.approved !== 'boolean') return null
      return { type, attempt, approvalId: payload.approval_id, approved: payload.approved, ...(payload.answered === true ? { answered: true } : {}) }
    }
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
        return { type, ...common, args: optional(payload.args, 'string'), argsTruncated: payload.args_truncated === true }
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
        ...(sharedFiles(payload.files) ? { files: sharedFiles(payload.files) } : {}),
      }
    }
    return { type: type as 'attempt.started' | 'attempt.resumed' | 'attempt.failed', attempt }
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
        if (event.type === 'task.failed') outcome = { status: 'failed', reason: event.reason, detail: event.detail }
        if (event.type === 'task.cancelled') outcome = { status: 'cancelled' }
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
