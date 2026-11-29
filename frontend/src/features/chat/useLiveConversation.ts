import { useCallback, useEffect, useRef, useState } from 'react'

import { ApiError, getMessageTask, listMessages, postMessage, type ServerMessage } from '@/lib/api'
import { useConversations } from '@/lib/conversations'
import { followTask, type TaskEvent } from '@/lib/task-stream'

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

export type PendingReply = { phase: ReplyPhase; attempt: number; text: string; since: number }

export type LoadState = 'loading' | 'ready' | 'not-found' | 'error'

const MAX_ATTEMPTS = 3

function applyEvent(current: PendingReply | null, event: TaskEvent): PendingReply | null {
  const base = current ?? { phase: 'waiting' as const, attempt: 0, text: '', since: Date.now() }
  switch (event.type) {
    // A retry is a separate model call: drop the partial text of the failed one.
    case 'attempt.started':
      return { ...base, phase: 'thinking', attempt: event.attempt, text: '' }
    case 'assistant.delta':
      return { ...base, phase: 'streaming', attempt: event.attempt, text: (base.attempt === event.attempt ? base.text : '') + event.content }
    case 'attempt.failed':
      return { ...base, phase: 'retrying', attempt: event.attempt, text: '' }
    default:
      return base
  }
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
  const controller = useRef<AbortController | null>(null)
  // Mirrors `pending` for event handlers that must not wait for a re-render.
  const busy = useRef(false)

  const setReply = useCallback((next: PendingReply | null | ((current: PendingReply | null) => PendingReply | null)) => {
    setPending(current => {
      const value = typeof next === 'function' ? next(current) : next
      busy.current = value !== null
      return value
    })
  }, [])

  /** Streams the task answering the latest user message into `pending`, then into the history. */
  const follow = useCallback(
    async (taskId: number, signal: AbortSignal) => {
      setReply(current => ({ phase: 'waiting', attempt: 0, text: '', since: current?.since ?? Date.now() }))
      try {
        const outcome = await followTask(taskId, event => setReply(current => applyEvent(current, event)), signal)
        if (outcome.status === 'failed') {
          setReply(null)
          setFailure(failureMessage(outcome.reason))
          return
        }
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
        else await follow(task.id, abort.signal)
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
    async (text: string): Promise<boolean> => {
      const signal = controller.current?.signal
      if (busy.current || !signal) return false
      setFailure(null)
      setNotice(null)
      const optimistic: ServerMessage = { id: -Date.now(), conversation_id: conversationId, role: 'user', content: text, created_at: new Date().toISOString() }
      setMessages(list => [...list, optimistic])
      setReply({ phase: 'sending', attempt: 0, text: '', since: Date.now() })

      let saved: ServerMessage
      try {
        saved = await postMessage(conversationId, text)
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
          await follow(task.id, signal)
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

  return { messages, load, loadError, pending, failure, notice, dismissNotice: () => setNotice(null), send, reload: () => setReloadKey(key => key + 1) }
}
