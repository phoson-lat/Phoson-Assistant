import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { AlertTriangle, Cpu, Globe, RotateCw, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { useSettingsDialog } from '@/features/settings/SettingsDialog'
import { ApiError, createConversation, getAgentModel, postMessage, type ServerMessage } from '@/lib/api'
import { useConversations } from '@/lib/conversations'
import type { ChatMessage } from '@/lib/sample-data'
import { cn } from '@/lib/utils'
import { Composer, Message, RichText, Welcome } from './chat-ui'
import { useLiveConversation, type PendingReply } from './useLiveConversation'

/* The chat backed by the server: conversations, queued replies and their live stream. */

const HINT = 'Agents can make mistakes. Sensitive actions always ask for approval.'
const BUSY_HINT = 'Wait for the reply to finish before sending another message.'
/** After this long without a worker picking the reply up, say so. */
const SLOW_START_MS = 20_000

const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const titleFrom = (text: string) => {
  const line = text.trim().split('\n')[0]
  return line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line
}

function toChatMessage(message: ServerMessage): ChatMessage {
  return message.role === 'assistant'
    ? { id: String(message.id), role: 'agent', text: message.content, time: timeLabel(message.created_at) }
    : { id: String(message.id), role: 'user', text: message.content, time: timeLabel(message.created_at) }
}

const noop = () => {}

/* ── Agent model check ──────────────────────────────────────────────────── */

/**
 * Whether the agent has a model. Without one every reply fails after its retries,
 * so the chat says so up front. Checked again when settings close or a reply fails.
 */
function useAgentModelMissing(recheckOn: unknown) {
  const { section } = useSettingsDialog()
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    if (section !== null) return
    let cancelled = false
    getAgentModel()
      .then(model => !cancelled && setMissing(model === null))
      // Unknown is not missing: let the server decide.
      .catch(() => !cancelled && setMissing(false))
    return () => {
      cancelled = true
    }
  }, [section, recheckOn])
  return missing
}

function NoModelNotice() {
  const { open } = useSettingsDialog()
  return (
    <div role="alert" className="mx-auto mb-2 flex w-full max-w-3xl flex-col gap-2 px-4 sm:flex-row sm:items-center">
      <p className="flex flex-1 items-start gap-2 text-xs text-warning">
        <Cpu className="mt-0.5 size-3.5 shrink-0" />
        Your agent has no model yet. Add a provider and choose a model to start chatting.
      </p>
      <Button type="button" variant="outline" size="sm" className="self-start sm:self-auto" onClick={() => open('models')}>
        Choose a model
      </Button>
    </div>
  )
}

const NO_MODEL_HINT = 'Choose a model for your agent first.'

/* ── Reply in progress ──────────────────────────────────────────────────── */

function useElapsed(since: number) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return now - since
}

function statusText(reply: PendingReply, slow: boolean) {
  switch (reply.phase) {
    case 'sending':
      return 'Sending…'
    case 'waiting':
      return slow ? 'No agent has picked this up yet. Check that the agent worker is running.' : 'Waiting for the agent…'
    case 'thinking':
      return reply.attempt > 1 ? `Thinking… (attempt ${reply.attempt} of 3)` : 'Thinking…'
    case 'retrying':
      return `Attempt ${reply.attempt} failed. Retrying…`
    case 'streaming':
      return 'Writing…'
  }
}

function PendingReplyView({ reply }: { reply: PendingReply }) {
  const elapsed = useElapsed(reply.since)
  const slow = reply.phase === 'waiting' && elapsed > SLOW_START_MS
  return (
    <div className="flex flex-col">
      {reply.text && (
        <div className="chat-bubble-agent mt-1 whitespace-pre-wrap text-[0.9375rem] leading-relaxed" aria-busy="true">
          <RichText text={reply.text} />
          <span className="ml-0.5 inline-block h-[1em] w-[2px] translate-y-[2px] animate-pulse bg-violet" aria-hidden />
        </div>
      )}
      <p role="status" className={cn('mt-1 flex items-center gap-2 text-xs', slow || reply.phase === 'retrying' ? 'text-warning' : 'text-muted-foreground')}>
        {reply.phase !== 'streaming' && (
          <span className="phoson-dots inline-flex gap-0.5" aria-hidden>
            <span className="size-1 rounded-full bg-current" />
            <span className="size-1 rounded-full bg-current" />
            <span className="size-1 rounded-full bg-current" />
          </span>
        )}
        {statusText(reply, slow)}
      </p>
    </div>
  )
}

/* ── One conversation ───────────────────────────────────────────────────── */

function Conversation({ id }: { id: number }) {
  const { conversations } = useConversations()
  const { messages, load, loadError, pending, failure, notice, dismissNotice, send, reload } = useLiveConversation(id)
  const noModel = useAgentModelMissing(failure)
  const scrollRef = useRef<HTMLDivElement>(null)
  const title = conversations.find(item => item.id === id)?.title ?? 'Conversation'

  // Follow the conversation as it grows, including streamed text.
  useEffect(() => {
    scrollRef.current?.scrollTo?.({ top: scrollRef.current.scrollHeight })
  }, [messages.length, pending?.text, pending?.phase])

  if (load === 'not-found') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
        <p className="text-sm font-medium">Conversation not found</p>
        <Link to="/chat" className="text-xs text-violet-soft hover:underline">
          Start a new conversation
        </Link>
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col" aria-labelledby="page-title" role="region">
      <div className="flex items-center gap-2 border-b border-[var(--dashboard-border)] px-4 py-2.5">
        <Globe className="size-[18px] shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <h1 id="page-title" className="truncate text-sm font-medium">
            {title}
          </h1>
          <p className="truncate text-xs text-muted-foreground">Web conversation</p>
        </div>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-4 py-6">
          {load === 'loading' && (
            <p role="status" className="text-center text-xs text-muted-foreground">
              Loading conversation…
            </p>
          )}
          {load === 'error' && (
            <div role="alert" className="flex flex-col items-center gap-3 text-center text-xs">
              <p className="text-danger">{loadError}</p>
              <Button variant="outline" size="sm" onClick={reload}>
                <RotateCw />
                Try again
              </Button>
            </div>
          )}
          {messages.map(message => (
            <Message key={message.id} message={toChatMessage(message)} onDecide={noop} />
          ))}
          {pending && <PendingReplyView reply={pending} />}
          {failure && (
            <div role="alert" className="flex gap-2.5 rounded-[var(--radius)] border border-danger/35 p-3 text-xs">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-danger" />
              <p>{failure}</p>
            </div>
          )}
        </div>
      </div>

      {notice && (
        <div role="alert" className="mx-auto mb-2 flex w-full max-w-3xl items-start gap-2 px-4 text-xs text-warning">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <p className="flex-1">{notice}</p>
          <button type="button" onClick={dismissNotice} aria-label="Dismiss" className="text-muted-foreground hover:text-foreground">
            <X className="size-3.5" />
          </button>
        </div>
      )}
      {noModel && !pending && <NoModelNotice />}
      <Composer
        onSend={send}
        placeholder="Message your agent…"
        hint={HINT}
        busy={pending !== null || load !== 'ready' || noModel}
        busyHint={pending ? BUSY_HINT : noModel ? NO_MODEL_HINT : undefined}
      />
    </div>
  )
}

/* ── New conversation ───────────────────────────────────────────────────── */

function NewConversation() {
  const navigate = useNavigate()
  const { add, remove } = useConversations()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const noModel = useAgentModelMissing(null)

  async function start(text: string) {
    if (busy) return false
    setBusy(true)
    setError('')
    let conversationId: number | null = null
    try {
      const title = titleFrom(text)
      const conversation = await createConversation(title)
      conversationId = conversation.id
      add({ id: conversation.id, title, createdAt: conversation.created_at, updatedAt: new Date().toISOString() })
      await postMessage(conversation.id, text)
      // The conversation view picks up the queued reply and streams it.
      navigate(`/chat/${conversation.id}`)
      return true
    } catch (cause) {
      // An empty conversation is not worth keeping in the sidebar.
      if (conversationId !== null) remove(conversationId)
      setError(cause instanceof ApiError || cause instanceof Error ? cause.message : 'Could not start the conversation.')
      return false
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col" aria-labelledby="page-title" role="region">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <Welcome onPick={text => void (noModel ? undefined : start(text))} />
      </div>
      {error && (
        <p role="alert" className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 px-4 text-xs text-danger">
          <AlertTriangle className="size-3.5 shrink-0" />
          {error}
        </p>
      )}
      {noModel && <NoModelNotice />}
      <Composer onSend={start} placeholder="Ask your agent anything…" hint={HINT} busy={busy || noModel} busyHint={busy ? 'Starting the conversation…' : noModel ? NO_MODEL_HINT : undefined} />
    </div>
  )
}

export function LiveChat() {
  const { threadId } = useParams()
  if (!threadId) return <NewConversation />
  const id = Number(threadId)
  if (!Number.isSafeInteger(id) || id <= 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
        <p className="text-sm font-medium">Conversation not found</p>
        <Link to="/chat" className="text-xs text-violet-soft hover:underline">
          Start a new conversation
        </Link>
      </div>
    )
  }
  // Remount per conversation so its stream and state never leak into another.
  return <Conversation key={id} id={id} />
}
