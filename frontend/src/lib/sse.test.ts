import { describe, expect, it } from 'vitest'

import { createSseParser, type SseMessage } from './sse'

function parse(...chunks: string[]) {
  const messages: SseMessage[] = []
  const parser = createSseParser(message => messages.push(message))
  chunks.forEach(chunk => parser.feed(chunk))
  return { messages, parser }
}

describe('createSseParser', () => {
  it('reads id, event and data, and ignores comments', () => {
    const { messages, parser } = parse(': keep-alive\n\nid: 3\nevent: assistant.delta\ndata: {"content":"Hi"}\n\n')
    expect(messages).toEqual([{ id: '3', event: 'assistant.delta', data: '{"content":"Hi"}' }])
    expect(parser.lastEventId).toBe('3')
  })

  it('handles events and line endings split across chunks', () => {
    const { messages } = parse('id: 1\r', '\nevent: attempt.started\r\nda', 'ta: {}\r\n', '\r\nid: 2\ndata: x\n', '\n')
    expect(messages).toEqual([
      { id: '1', event: 'attempt.started', data: '{}' },
      { id: '2', event: 'message', data: 'x' },
    ])
  })

  it('joins multi-line data and keeps the last id for later events', () => {
    const { messages } = parse('id: 9\ndata: one\ndata: two\n\nevent: ping\ndata: three\n\n')
    expect(messages[0].data).toBe('one\ntwo')
    expect(messages[1]).toEqual({ id: '9', event: 'ping', data: 'three' })
  })

  it('does not dispatch until the blank line arrives', () => {
    const { messages } = parse('id: 1\ndata: partial')
    expect(messages).toEqual([])
  })
})
