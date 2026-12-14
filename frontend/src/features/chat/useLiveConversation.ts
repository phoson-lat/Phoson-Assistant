import { useCallback, useEffect, useRef, useState } from 'react'

import { ApiError, getMessageTask, listMessages, postMessage, stopTask, type AttachmentView, type ServerMessage } from '@/lib/api'
import { useConversations } from '@/lib/conversations'
import { followTask, type TaskEvent } from '@/lib/task-stream'
import { applyPartEvent, hasTools, replyText, type ReplyPart } from './reply-parts'

/*
 * One server-backed conversation: its history, the reply being generated, and sending.
 * Opening a conversation whose last message is the user's picks up that reply's task
 * and replays its stored events, so a reload or a second tab shows the same progress.
 */

export type ReplyPhase =
  /** The message is being saved. */
  | 'sending'
  /** Saved and queued; no worker has started on it yet. */
  | 'waiting'
  /** A model call started; no text yet. */
  | 'thinking'
  | 'streaming'
  /** An attempt failed and the task will run again. */
  | 'retrying'

/** The reply being generated: text and tool calls in the order they happened. */
export type PendingReply = { phase: ReplyPhase; attempt: number; since: number; parts: ReplyPart[] }

export type LoadState = 'loading' | 'ready' | 'not-found' | 'error'

const MAX_ATTEMPTS = 3

function applyEvent(current: PendingReply | null, event: TaskEvent): PendingReply | null {
  const base: PendingReply = current ?? { phase: 'waiting', attempt: 0, since: Date.now(), parts: [] }
  switch (event.type) {
    // A new attempt is a separate model call that starts from scratch: clear its text and tools.
    case 'attempt.started':
      return { ...base, phase: 'thinking', attempt: event.attempt, parts: [] }
    case 'attempt.failed':
      return { ...base, phase: 'retrying', attempt: event.attempt, parts: [] }
    case 'assistant.delta':
      return { ...base, phase: 'streaming', attempt: event.attempt, parts: applyPartEvent(base.parts, event) }
    case 'tool.composing':
    case 'tool.started':
    case 'tool.completed':
      return { ...base, parts: applyPartEvent(base.parts, event) }
    default:
      return base
  }
}

/**
 * The parts to keep with the finished reply. The final text is authoritative: if the
 * streamed text differs (a retried model turn can leak partial text), keep the tools
 * and show the final text after them.
 */
function finalParts(parts: ReplyPart[], content: string): ReplyPart[] {
  if (replyText(parts) === content) return parts
  return [...parts.filter(part => part.kind === 'tool'), ...(content ? [{ kind: 'text' as const, text: content }] : [])]
}

function failureMessage(reason?: string) {
  if (reason === 'lease_expired') return 'The agent stopped responding before finishing. Send your message again to retry.'
  return `The agent could not answer after ${MAX_ATTEMPTS} attempts. Send your message again to retry.`
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError'

export function useLiveConversation(conversationId: number) {
  const { touch, remove } = useConversations()
  const [messages, setMessages] = useState<ServerMessage[]>([])
  const [load, setLoad] = useState<LoadState>('loading')
  const [loadError, setLoadError] = useState('')
  const [pending, setPending] = useState<PendingReply | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  /**
   * Tool activity of finished replies, by the id of the user message they answer.
   * The server keeps only the final text, so this lasts until the page reloads.
   */
  const [turnParts, setTurnParts] = useState<Record<number, ReplyPart[]>>({})
  const controller = useRef<AbortController | null>(null)
  /**
   * The reply as of the latest event, updated synchronously. A state updater would run
   * only at the next render, so a stream arriving in one chunk could finish before its
   * tool events were applied, and the finished reply would lose them.
   */
  const replyRef = useRef<PendingReply | null>(null)
  /** User message whose reply is being followed; the stop endpoint targets its task. */
  const pendingMessageIdRef = useRef<number | null>(null)
  // Mirrors `pending` for event handlers that must not wait for a re-render.
  const busy = useRef(false)

  const setReply = useCallback((next: PendingReply | null | ((current: PendingReply | null) => PendingReply | null)) => {
    const value = typeof next === 'function' ? next(replyRef.current) : next
    replyRef.current = value
    busy.current = value !== null
    setPending(value)
  }, [])

  /** Streams the task answering the latest user message into `pending`, then into the history. */
  const follow = useCallback(
    async (taskId: number, userMessageId: number, signal: AbortSignal) => {
      pendingMessageIdRef.current = userMessageId
      setReply(current => ({ phase: 'waiting', attempt: 0, since: current?.since ?? Date.now(), parts: [] }))
      try {
        const outcome = await followTask(taskId, event => setReply(current => applyEvent(current, event)), signal)
        if (outcome.status === 'cancelled') {
          // Stopped by the user: keep whatever was already streamed/persisted.
          const parts = replyRef.current?.parts ?? []
          const content = replyText(parts)
          if (hasTools(parts)) setTurnParts(map => ({ ...map, [userMessageId]: parts }))
          if (content) {
            setMessages(list => [...list, { id: -Date.now(), conversation_id: conversationId, role: 'assistant', content, created_at: new Date().toISOString() }])
          }
          setReply(null)
          pendingMessageIdRef.current = null
          touch(conversationId)
          listMessages(conversationId, signal)
            .then(setMessages)
            .catch(() => {})
          return
        }
        if (outcome.status === 'failed') {
          setReply(null)
          setFailure(failureMessage(outcome.reason))
          return
        }
        // Keep the tool activity with the finished reply, in order.
        const parts = finalParts(replyRef.current?.parts ?? [], outcome.content)
        if (hasTools(parts)) setTurnParts(map => ({ ...map, [userMessageId]: parts }))
        // Show the reply at once, then sync with the server for its real id.
        setMessages(list => [...list, { id: -Date.now(), conversation_id: conversationId, role: 'assistant', content: outcome.content, created_at: new Date().toISOString() }])
        setReply(null)
        touch(conversationId)
        listMessages(conversationId, signal)
          .then(setMessages)
          .catch(() => {})
      } catch (error) {
        if (signal.aborted || isAbort(error)) return
        setReply(null)
        setFailure(error instanceof Error ? error.message : 'Lost track of the reply. Reload to check for it.')
      }
    },
    [conversationId, setReply, touch],
  )

  // Load the history and resume a reply that is still being generated.
  useEffect(() => {
    const abort = new AbortController()
    controller.current = abort
    setLoad('loading')
    setMessages([])
    setReply(null)
    setFailure(null)
    setNotice(null)
    setTurnParts({})
    ;(async () => {
      try {
        const history = await listMessages(conversationId, abort.signal)
        setMessages(history)
        setLoad('ready')
        const last = history.at(-1)
        if (last?.role !== 'user') return
        const task = await getMessageTask(conversationId, last.id, abort.signal)
        if (task.status === 'failed') setFailure(failureMessage())
        else if (task.status === 'done') setMessages(await listMessages(conversationId, abort.signal))
        else await follow(task.id, last.id, abort.signal)
      } catch (error) {
        if (abort.signal.aborted || isAbort(error)) return
        if (error instanceof ApiError && error.status === 404) {
          setLoad('not-found')
          remove(conversationId)
          return
        }
        setLoad('error')
        setLoadError(error instanceof Error ? error.message : 'Could not load this conversation.')
      }
    })()
    return () => abort.abort()
  }, [conversationId, reloadKey, follow, remove, setReply])

  /** Sends a message. Resolves once the server accepted it (true) or refused it (false); the reply streams on. */
  const send = useCallback(
    async (text: string, attachments: AttachmentView[] = []): Promise<boolean> => {
      const signal = controller.current?.signal
      if (busy.current || !signal) return false
      setFailure(null)
      setNotice(null)
      const optimistic: ServerMessage = {
        id: -Date.now(), conversation_id: conversationId, role: 'user', content: text,
        created_at: new Date().toISOString(), attachments: attachments.length ? attachments : undefined,
      }
      setMessages(list => [...list, optimistic])
      setReply({ phase: 'sending', attempt: 0, since: Date.now(), parts: [] })

      let saved: ServerMessage
      try {
        saved = await postMessage(conversationId, text, attachments.map(attachment => attachment.id))
      } catch (error) {
        setMessages(list => list.filter(message => message.id !== optimistic.id))
        setReply(null)
        setNotice(
          error instanceof ApiError && error.status === 409
            ? 'The agent is still answering your previous message. Send this one when it finishes.'
            : error instanceof Error
              ? error.message
              : 'Could not send the message.',
        )
        return false
      }

      setMessages(list => list.map(message => (message.id === optimistic.id ? saved : message)))
      touch(conversationId)
      void (async () => {
        try {
          const task = await getMessageTask(conversationId, saved.id, signal)
          await follow(task.id, saved.id, signal)
        } catch (error) {
          if (signal.aborted || isAbort(error)) return
          setReply(null)
          setFailure(error instanceof Error ? error.message : 'Lost track of the reply. Reload to check for it.')
        }
      })()
      return true
    },
    [conversationId, follow, setReply, touch],
  )

  /** Asks the worker to stop the pending reply; it lands at the next token/tool boundary. */
  const stop = useCallback(async () => {
    const messageId = pendingMessageIdRef.current
    if (messageId === null) return
    try {
      await stopTask(conversationId, messageId)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not stop the reply.')
    }
  }, [conversationId])

  return { messages, turnParts, load, loadError, pending, failure, notice, dismissNotice: () => setNotice(null), send, stop, reload: () => setReloadKey(key => key + 1) }
}
