/*
 * Incremental Server-Sent Events parser for streams read with fetch. Native
 * EventSource cannot send an Authorization header, so the app reads the body
 * itself and feeds the decoded text here.
 * Follows the WHATWG event-stream format: \n, \r\n and \r line endings,
 * comments, multi-line data, and an id that persists across events.
 */

export type SseMessage = { id?: string; event: string; data: string }

export function createSseParser(onMessage: (message: SseMessage) => void) {
  let buffer = ''
  let data: string[] = []
  let event = ''
  let lastId: string | undefined

  function dispatch() {
    if (data.length > 0) onMessage({ id: lastId, event: event || 'message', data: data.join('\n') })
    data = []
    event = ''
  }

  function line(text: string) {
    if (text === '') return dispatch()
    // Comments, such as the server's ": keep-alive".
    if (text.startsWith(':')) return
    const colon = text.indexOf(':')
    const field = colon === -1 ? text : text.slice(0, colon)
    let value = colon === -1 ? '' : text.slice(colon + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') data.push(value)
    else if (field === 'event') event = value
    else if (field === 'id' && !value.includes('\0')) lastId = value
  }

  return {
    feed(chunk: string) {
      buffer += chunk
      const breaks = /\r\n|\r|\n/g
      let start = 0
      let match: RegExpExecArray | null
      while ((match = breaks.exec(buffer))) {
        // A trailing \r may be the first half of a \r\n split across chunks.
        if (match[0] === '\r' && match.index === buffer.length - 1) break
        line(buffer.slice(start, match.index))
        start = breaks.lastIndex
      }
      buffer = buffer.slice(start)
    },
    /** The last event id seen, for Last-Event-ID on reconnect. */
    get lastEventId() {
      return lastId
    },
  }
}
