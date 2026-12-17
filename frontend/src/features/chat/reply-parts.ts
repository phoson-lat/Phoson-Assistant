import type { Attachment } from '@/lib/api'
import type { TaskEvent } from '@/lib/task-stream'

/*
 * A reply as ordered parts (text and tool calls interleaved as they happened),
 * like Phoson-Desktop's MessagePart. Parts are updated in place so rows never jump.
 */

export type ToolStatus = 'composing' | 'running' | 'completed' | 'failed'

export type ToolCall = {
  /** Server call id; empty while the model is still composing the call. */
  callId: string
  /** Position within the model turn; restarts at 0 every turn. */
  index?: number
  tool: string
  status: ToolStatus
  label?: string
  /** JSON string capped by the server; display text when truncated. */
  args?: string
  argsTruncated?: boolean
  result?: string
  resultTruncated?: boolean
  error?: string
  durationMs?: number
  /** Files the call shared with the user (view_image, send_file). */
  files?: Attachment[]
}

/** A tool call the run paused on until the user approves or rejects it. */
export type ApprovalAsk = {
  id: number
  tool: string
  callId: string
  /** JSON string capped by the server. */
  args?: string
  argsTruncated?: boolean
  status: 'pending' | 'approved' | 'rejected' | 'answered'
}

export type ReplyPart = { kind: 'text'; text: string } | { kind: 'tool'; tool: ToolCall } | { kind: 'approval'; approval: ApprovalAsk }

/** The approval the reply is waiting on, if any. */
export const pendingApproval = (parts: ReplyPart[]) =>
  parts.find((part): part is { kind: 'approval'; approval: ApprovalAsk } => part.kind === 'approval' && part.approval.status === 'pending')?.approval

export const replyText = (parts: ReplyPart[]) => parts.map(part => (part.kind === 'text' ? part.text : '')).join('')

export const hasTools = (parts: ReplyPart[]) => parts.some(part => part.kind === 'tool')

function appendText(parts: ReplyPart[], text: string): ReplyPart[] {
  if (!text) return parts
  const last = parts.at(-1)
  // Adjacent text is one block; text after a tool starts a new one.
  if (last?.kind === 'text') return [...parts.slice(0, -1), { kind: 'text', text: last.text + text }]
  return [...parts, { kind: 'text', text }]
}

/** Index of the last part matching `match`, searching from the end. */
function findLast(parts: ReplyPart[], match: (tool: ToolCall) => boolean) {
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const part = parts[i]
    if (part.kind === 'tool' && match(part.tool)) return i
  }
  return -1
}

const replaceAt = (parts: ReplyPart[], at: number, tool: ToolCall): ReplyPart[] => parts.map((part, i) => (i === at ? { kind: 'tool', tool } : part))

/**
 * Applies one stream event to the parts. Correlation follows the server contract:
 * composing calls are matched by index (only those still composing, since index
 * restarts every model turn); started calls take over that placeholder; completed
 * calls are matched by call id and keep the arguments from when they started.
 */
export function applyPartEvent(parts: ReplyPart[], event: TaskEvent): ReplyPart[] {
  switch (event.type) {
    case 'assistant.delta':
      return appendText(parts, event.content)
    case 'approval.requested':
      if (parts.some(part => part.kind === 'approval' && part.approval.id === event.approvalId)) return parts
      // The run pauses before any of this step's calls runs: calls still being composed
      // are not running, and they start again (with their arguments) when it resumes.
      return [
        ...parts.filter(part => !(part.kind === 'tool' && part.tool.status === 'composing')),
        { kind: 'approval', approval: { id: event.approvalId, tool: event.tool, callId: event.callId, args: event.args, argsTruncated: event.argsTruncated, status: 'pending' } },
      ]
    case 'approval.decided':
      return parts.map(part =>
        part.kind === 'approval' && part.approval.id === event.approvalId ? { kind: 'approval', approval: { ...part.approval, status: event.answered ? 'answered' : event.approved ? 'approved' : 'rejected' } } : part,
      )
    case 'tool.composing': {
      const at = findLast(parts, tool => tool.status === 'composing' && tool.index === event.index)
      if (at === -1) return [...parts, { kind: 'tool', tool: { callId: '', index: event.index, tool: event.tool, status: 'composing' } }]
      const current = (parts[at] as { kind: 'tool'; tool: ToolCall }).tool
      // A later event names a call that started out unnamed; never blank a known name.
      return replaceAt(parts, at, { ...current, tool: event.tool || current.tool })
    }
    case 'tool.started': {
      const started: ToolCall = {
        callId: event.callId,
        index: event.index,
        tool: event.tool,
        status: 'running',
        label: event.label,
        args: event.args,
        argsTruncated: event.argsTruncated,
      }
      const existing = findLast(parts, tool => tool.callId === event.callId)
      if (existing !== -1) return replaceAt(parts, existing, started)
      const placeholder = event.index === undefined ? -1 : findLast(parts, tool => tool.status === 'composing' && tool.index === event.index)
      return placeholder === -1 ? [...parts, { kind: 'tool', tool: started }] : replaceAt(parts, placeholder, started)
    }
    case 'tool.completed': {
      const at = findLast(parts, tool => tool.callId === event.callId)
      const previous = at === -1 ? undefined : (parts[at] as { kind: 'tool'; tool: ToolCall }).tool
      const done: ToolCall = {
        ...previous,
        callId: event.callId,
        index: event.index ?? previous?.index,
        tool: event.tool || previous?.tool || '',
        status: event.success ? 'completed' : 'failed',
        label: event.label ?? previous?.label,
        result: event.result,
        resultTruncated: event.resultTruncated,
        error: event.error,
        durationMs: event.durationMs,
        ...(event.files ? { files: event.files } : {}),
      }
      return at === -1 ? [...parts, { kind: 'tool', tool: done }] : replaceAt(parts, at, done)
    }
    default:
      return parts
  }
}

/** Parts grouped for rendering: text blocks and runs of consecutive tool calls. */
export type Segment =
  | { kind: 'text'; text: string; index: number }
  | { kind: 'tools'; tools: ToolCall[]; index: number }
  | { kind: 'approval'; approval: ApprovalAsk; index: number }

export function segmentParts(parts: ReplyPart[]): Segment[] {
  const segments: Segment[] = []
  parts.forEach((part, index) => {
    const previous = segments.at(-1)
    if (part.kind === 'text') segments.push({ kind: 'text', text: part.text, index })
    else if (part.kind === 'approval') segments.push({ kind: 'approval', approval: part.approval, index })
    else if (previous?.kind === 'tools') previous.tools.push(part.tool)
    else segments.push({ kind: 'tools', tools: [part.tool], index })
  })
  return segments
}
