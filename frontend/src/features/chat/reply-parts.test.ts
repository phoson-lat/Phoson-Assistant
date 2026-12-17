import { describe, expect, it } from 'vitest'

import type { TaskEvent } from '@/lib/task-stream'
import { applyPartEvent, replyText, segmentParts, type ReplyPart, type ToolCall } from './reply-parts'

const run = (...events: TaskEvent[]) => events.reduce<ReplyPart[]>((parts, event) => applyPartEvent(parts, event), [])
const tools = (parts: ReplyPart[]) => parts.filter((part): part is { kind: 'tool'; tool: ToolCall } => part.kind === 'tool').map(part => part.tool)

const composing = (index: number, tool = ''): TaskEvent => ({ type: 'tool.composing', attempt: 1, index, tool })
const started = (callId: string, index?: number, args = '{"command":["ls"]}'): TaskEvent => ({ type: 'tool.started', attempt: 1, tool: 'sandbox_exec', callId, index, args })
const completed = (callId: string, extra: Partial<Extract<TaskEvent, { type: 'tool.completed' }>> = {}): TaskEvent => ({
  type: 'tool.completed',
  attempt: 1,
  tool: 'sandbox_exec',
  callId,
  success: true,
  ...extra,
})
const delta = (content: string): TaskEvent => ({ type: 'assistant.delta', attempt: 1, content })

describe('reply parts', () => {
  it('follows a call from composing to started to completed in one place', () => {
    const parts = run(composing(0), composing(0, 'sandbox_exec'), started('c1', 0), completed('c1', { durationMs: 412, result: 'out' }))
    expect(tools(parts)).toEqual([
      { callId: 'c1', index: 0, tool: 'sandbox_exec', status: 'completed', args: '{"command":["ls"]}', argsTruncated: undefined, label: undefined, result: 'out', resultTruncated: undefined, error: undefined, durationMs: 412 },
    ])
  })

  it('names an unnamed composing call without moving it, and never blanks a known name', () => {
    const named = run(composing(0), composing(0, 'sandbox_exec'))
    expect(tools(named)).toMatchObject([{ status: 'composing', tool: 'sandbox_exec' }])
    expect(tools(applyPartEvent(named, composing(0)))).toMatchObject([{ tool: 'sandbox_exec' }])
  })

  it('keeps text and tools in the order they happened, and rows in place as they update', () => {
    const parts = run(delta('Let me check. '), started('c1', 0), started('c2', 1), completed('c1'), delta('Done: '), delta('all good.'), completed('c2', { success: false, error: 'boom' }))
    expect(parts.map(part => (part.kind === 'text' ? `text:${part.text}` : part.kind === 'tool' ? `tool:${part.tool.callId}:${part.tool.status}` : `approval:${part.approval.id}`))).toEqual([
      'text:Let me check. ',
      'tool:c1:completed',
      'tool:c2:failed',
      'text:Done: all good.',
    ])
    expect(replyText(parts)).toBe('Let me check. Done: all good.')
    expect(segmentParts(parts).map(segment => segment.kind)).toEqual(['text', 'tools', 'text'])
  })

  it('matches placeholders only while composing: index restarts on every model turn', () => {
    // Turn 1 used index 0; turn 2 composes a new index 0 that must not touch call c1.
    const parts = run(composing(0, 'sandbox_exec'), started('c1', 0), completed('c1'), composing(0, 'sandbox_exec'), started('c2', 0))
    expect(tools(parts).map(tool => [tool.callId, tool.status])).toEqual([
      ['c1', 'completed'],
      ['c2', 'running'],
    ])
  })

  it('keeps the arguments from when the call started', () => {
    const parts = run(started('c1', 0, '{"command":["df","-h"]}'), completed('c1', { result: 'x' }))
    expect(tools(parts)[0].args).toBe('{"command":["df","-h"]}')
  })

  it('handles calls seen only when completed (resumed streams) by appending them', () => {
    expect(tools(run(completed('c9', { durationMs: 5 })))).toMatchObject([{ callId: 'c9', status: 'completed', durationMs: 5 }])
  })

  it('adds an approval request and marks it decided', () => {
    const asked = run(delta('Cleaning up. '), { type: 'tool.composing', attempt: 1, tool: 'sandbox_exec', index: 1 }, { type: 'approval.requested', attempt: 1, approvalId: 4, tool: 'sandbox_exec', callId: 'c1', args: '{"command":["rm","x"]}' })
    // The call still being composed is dropped: nothing runs while the run is paused.
    expect(asked.some(part => part.kind === 'tool')).toBe(false)
    expect(asked.at(-1)).toEqual({ kind: 'approval', approval: { id: 4, tool: 'sandbox_exec', callId: 'c1', args: '{"command":["rm","x"]}', argsTruncated: undefined, status: 'pending' } })
    // A replay does not add it twice.
    expect(applyPartEvent(asked, { type: 'approval.requested', attempt: 1, approvalId: 4, tool: 'sandbox_exec', callId: 'c1' })).toBe(asked)
    const decided = applyPartEvent(asked, { type: 'approval.decided', attempt: 1, approvalId: 4, approved: false })
    expect(decided.at(-1)).toMatchObject({ kind: 'approval', approval: { status: 'rejected' } })
  })

  it('keeps the files a completed call shared', () => {
    const file = { id: 9, filename: 'plot.png', mime_type: 'image/png', size_bytes: 10 }
    const parts = run({ type: 'tool.started', attempt: 1, tool: 'view_image', callId: 'v1' }, completed('v1', { files: [file] }))
    expect(tools(parts)).toMatchObject([{ callId: 'v1', status: 'completed', files: [file] }])
  })

  it('marks answered questions', () => {
    const asked = run({ type: 'approval.requested', attempt: 1, approvalId: 5, tool: 'ask_user', callId: 'q1', args: '{"questions":[]}' })
    const answered = applyPartEvent(asked, { type: 'approval.decided', attempt: 1, approvalId: 5, approved: true, answered: true })
    expect(answered.at(-1)).toMatchObject({ kind: 'approval', approval: { tool: 'ask_user', status: 'answered' } })
  })
})
