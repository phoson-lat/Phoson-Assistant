import { useCallback, useEffect, useRef, useState } from 'react'

import { ApiError, cancelWorkerTask, getMessageTask, listMessages, postMessageWithFiles, type ServerMessage } from '@/lib/api'
import { useConversations } from '@/lib/conversations'
import { describeFailure, followTask, type TaskEvent } from '@/lib/task-stream'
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
  /** Paused until the user approves or rejects a tool call. */
  | 'approval'

/** The reply being generated: text and tool calls in the order they happened. */
export type PendingReply = { phase: ReplyPhase; attempt: number; since: number; parts: ReplyPart[] }

export type LoadState = 'loading' | 'ready' | 'not-found' | 'error'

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
    case 'approval.requested':
      return { ...base, phase: 'approval', parts: applyPartEvent(base.parts, event) }
    // Decided: the run continues the same reply, so nothing is cleared.
    case 'approval.decided':
      return { ...base, phase: 'waiting', parts: applyPartEvent(base.parts, event) }
    case 'attempt.resumed':
      return { ...base, phase: 'thinking', attempt: event.attempt }
    default:
      return base
  }
}

/**
 * The parts to keep with the finished reply. The final text is authoritative: if the
 * streamed text differs (a retried model turn can leak partial text), keep the tools
 * and show the final text after them.
 */
// The stored reply separates text around tool calls with blank lines; the parts already are.
const squash = (text: string) => text.replace(/\s+/g, '')

function finalParts(parts: ReplyPart[], content: string): ReplyPart[] {
  if (squash(replyText(parts)) === squash(content)) return parts
  return [...parts.filter(part => part.kind !== 'text'), ...(content ? [{ kind: 'text' as const, text: content }] : [])]
}


const STOPPED = 'You stopped this reply. Send a message to continue.'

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
   * Tool activity of replies finished in this session, by the id of the user message
   * they answer, for replies the server returned without their parts.
   */
  const [turnParts, setTurnParts] = useState<Record<number, ReplyPart[]>>({})
  const controller = useRef<AbortController | null>(null)
  /**
   * The reply as of the latest event, updated synchronously. A state updater would run
   * only at the next render, so a stream arriving in one chunk could finish before its
   * tool events were applied, and the finished reply would lose them.
   */
  const replyRef = useRef<PendingReply | null>(null)
  // Mirrors `pending` for event handlers that must not wait for a re-render.
  const busy = useRef(false)
  /** The worker task being followed, so the reply can be stopped. */
  const followed = useRef<number | null>(null)
  const [stopping, setStopping] = useState(false)

  const setReply = useCallback((next: PendingReply | null | ((current: PendingReply | null) => PendingReply | null)) => {
    const value = typeof next === 'function' ? next(replyRef.current) : next
    replyRef.current = value
    busy.current = value !== null
    setPending(value)
  }, [])

  /** Streams the task answering the latest user message into `pending`, then into the history. */
  const follow = useCallback(
    async (taskId: number, userMessageId: number, signal: AbortSignal) => {
      setReply(current => ({ phase: 'waiting', attempt: 0, since: current?.since ?? Date.now(), parts: [] }))
      followed.current = taskId
      try {
        const outcome = await followTask(taskId, event => setReply(current => applyEvent(current, event)), signal)
        if (outcome.status === 'cancelled') {
          // The server kept what the reply had done and written; show it as stopped.
          const history = await listMessages(conversationId, signal).catch(() => null)
          if (history) setMessages(history)
          setReply(null)
          if (history?.at(-1)?.role !== 'assistant') setNotice(STOPPED)
          touch(conversationId)
          return
        }
        if (outcome.status === 'failed') {
          // A reply that failed after using tools is kept, with its error: show it in place.
          const history = await listMessages(conversationId, signal).catch(() => null)
          if (history) setMessages(history)
          setReply(null)
          if (!history?.at(-1)?.failure) setFailure(describeFailure(outcome.reason, outcome.detail))
          touch(conversationId)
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
      } finally {
        if (followed.current === taskId) followed.current = null
        setStopping(false)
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
        if (task.status === 'failed') setFailure(describeFailure(task.reason, task.detail))
        else if (task.status === 'cancelled') setNotice(STOPPED)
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
    async (text: string, files: File[] = []): Promise<boolean> => {
      const signal = controller.current?.signal
      if (busy.current || !signal) return false
      setFailure(null)
      setNotice(null)
      const optimistic: ServerMessage = { id: -Date.now(), conversation_id: conversationId, role: 'user', content: text, created_at: new Date().toISOString() }
      setMessages(list => [...list, optimistic])
      setReply({ phase: 'sending', attempt: 0, since: Date.now(), parts: [] })

      let saved: ServerMessage
      try {
        saved = await postMessageWithFiles(conversationId, text, files)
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

  /** Stops the reply being generated; the stream then ends with the cancellation. */
  const stop = useCallback(async () => {
    const taskId = followed.current
    if (taskId === null) return
    setStopping(true)
    try {
      await cancelWorkerTask(taskId)
    } catch (error) {
      setStopping(false)
      // 409: it finished on its own meanwhile, and the stream shows the result.
      if (!(error instanceof ApiError && error.status === 409)) setNotice(error instanceof Error ? error.message : 'Could not stop the reply.')
    }
  }, [])

  return {
    messages, turnParts, load, loadError, pending, failure, notice, dismissNotice: () => setNotice(null), send,
    reload: () => setReloadKey(key => key + 1), stop, stopping,
  }
}
