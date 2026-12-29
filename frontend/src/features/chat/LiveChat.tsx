import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { AlertTriangle, Cpu, Hammer, RotateCw, Trash2, X } from 'lucide-react'

import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { useSettingsDialog } from '@/features/settings/SettingsDialog'
import { useAgentModel } from '@/lib/agent-model'
import { ApiError, createConversation, getConversation, postMessageWithFiles, type Attachment, type ConversationSummary, type ServerMessage } from '@/lib/api'
import { referencedPaths } from '@/lib/local-path'
import { ReplyFilesProvider } from '@/features/files/reply-files'
import { useConversations } from '@/lib/conversations'
import { MessageScroller, MessageScrollerItem } from '@/components/ui/message-scroller'
import type { ChatMessage } from '@/lib/sample-data'
import { ThinkingIndicator } from '@/components/thinking-indicator'
import { Spinner } from '@/components/ui/spinner'
import { BrowserLive, browserSteps } from './BrowserLive'
import { Composer, Message, TurnError, Welcome } from './chat-ui'
import { ModelPicker } from './ModelPicker'
import { ReasoningEffortPicker } from './ReasoningEffortPicker'
import { SuggestionCards } from './Suggestions'
import { TelegramReadOnly } from './TelegramReadOnly'
import { useDeleteConversation } from './use-delete-conversation'
import { pendingApproval, type ReplyPart } from './reply-parts'
import { ReplyParts } from './tool-ui'
import { useLiveConversation, type PendingReply } from './useLiveConversation'

/* The chat backed by the server: conversations, queued replies and their live stream. */

const HINT = 'Agents can make mistakes. Sensitive actions always ask for approval.'
const BUSY_HINT = 'Wait for the reply to finish, or stop it, before sending another message.'
const APPROVAL_HINT = 'The agent is waiting for your approval above. Approve, reject, or stop it to send another message.'
const QUESTION_HINT = 'The agent asked you something above. Answer, skip, or stop it to send another message.'
/** After this long without a worker picking the reply up, say so. */
const SLOW_START_MS = 20_000

const timeLabel = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const titleFrom = (text: string) => {
  const line = text.trim().split('\n')[0]
  return line.length > 60 ? `${line.slice(0, 60).trimEnd()}…` : line
}

function toChatMessage(message: ServerMessage): ChatMessage {
  return message.role === 'assistant'
    ? { id: String(message.id), role: 'agent', text: message.content, time: timeLabel(message.created_at), stopped: message.stopped, failure: message.failure, usage: message.usage }
    : { id: String(message.id), role: 'user', text: message.content, time: timeLabel(message.created_at) }
}

const noop = () => {}
const NO_FILES: Attachment[] = []

const toolFiles = (parts: ReplyPart[] | null | undefined) => (parts ?? []).flatMap(part => (part.kind === 'tool' ? part.tool.files ?? [] : []))

/** Every file in the conversation, so a reply can show the ones it names. */
function conversationFiles(messages: ServerMessage[], turnParts: Record<number, ReplyPart[]>, pending: PendingReply | null): Attachment[] {
  return [
    ...messages.flatMap(message => [...(message.attachments ?? []), ...toolFiles(message.parts)]),
    ...Object.values(turnParts).flatMap(toolFiles),
    ...toolFiles(pending?.parts),
  ]
}

/**
 * The files each saved message may name: its own version of a path first, then the latest
 * one shared before it, then any other. Without this, a later report.txt would replace an
 * earlier one in the replies that showed it.
 */
function filesByMessage(messages: ServerMessage[], turnParts: Record<number, ReplyPart[]>): Map<number, Attachment[]> {
  const own = messages.map((message, i) => [
    ...(message.attachments ?? []),
    ...toolFiles(message.role === 'assistant' ? (message.parts ?? partsFor(turnParts, messages, i)) : message.parts),
  ])
  const all = own.flat()
  const result = new Map<number, Attachment[]>()
  const earlier: Attachment[] = []
  messages.forEach((message, i) => {
    earlier.push(...own[i])
    // The last file listed for a path wins.
    if (message.role === 'assistant') result.set(message.id, [...all, ...earlier])
  })
  return result
}

/** A reply's files, less those it already shows in place with markdown. */
function listedAttachments(message: ServerMessage) {
  const files = message.attachments
  if (!files?.length || message.role !== 'assistant') return files
  const shown = referencedPaths(message.content)
  return files.filter(file => !file.source_path || !shown.has(file.source_path))
}

/** Tool activity kept for an assistant message, found by the user message it answers. */
function partsFor(turnParts: Record<number, ReplyPart[]>, messages: ServerMessage[], index: number) {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') return turnParts[messages[i].id]
  }
  return undefined
}

/* ── Agent model check ──────────────────────────────────────────────────── */

/**
 * Whether the agent has a model. Without one every reply fails after its retries,
 * so the chat says so up front. Checked again when settings close or a reply fails.
 */
function useAgentModelMissing(recheckOn: unknown) {
  const { section } = useSettingsDialog()
  const { model, refresh } = useAgentModel()
  // The provider loads it once; check again only when settings close (they may have
  // changed it) or a reply fails (it may have been removed), never just for mounting.
  const previous = useRef({ section, recheckOn })
  useEffect(() => {
    const before = previous.current
    previous.current = { section, recheckOn }
    const settingsClosed = before.section !== null && section === null
    const failedSince = before.recheckOn !== recheckOn && Boolean(recheckOn)
    if (settingsClosed || failedSince) refresh()
  }, [section, recheckOn, refresh])
  return model === null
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

/** True once `active` has lasted `ms` since `since`: one timer, no re-render every second. */
function useElapsedOver(since: number, ms: number, active: boolean) {
  const [over, setOver] = useState(() => Date.now() - since >= ms)
  useEffect(() => {
    if (!active) return setOver(false)
    const remaining = since + ms - Date.now()
    if (remaining <= 0) return setOver(true)
    setOver(false)
    const timer = window.setTimeout(() => setOver(true), remaining)
    return () => window.clearTimeout(timer)
  }, [since, ms, active])
  return active && over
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
    case 'approval':
      return pendingApproval(reply.parts)?.tool === 'ask_user' ? 'Waiting for your answers' : 'Waiting for your approval'
  }
}

/**
 * The reply being generated, like Phoson-Desktop's streaming turn: "Thinking" until
 * text arrives, then the text itself rendered as Markdown as it streams.
 */
function PendingReplyView({ reply }: { reply: PendingReply }) {
  const slow = useElapsedOver(reply.since, SLOW_START_MS, reply.phase === 'waiting')
  const status = statusText(reply, slow)
  const last = reply.parts.at(-1)
  // Tools composing or running: say the agent is at work, even after earlier text.
  const working = reply.parts.some(part => part.kind === 'tool' && (part.tool.status === 'running' || part.tool.status === 'composing'))
  // Text still arriving speaks for itself; otherwise something visible fills the wait.
  const writing = last?.kind === 'text' && !working
  return (
    <div className="flex flex-col" aria-busy="true">
      <ReplyParts parts={reply.parts} streaming />
      {reply.phase === 'approval' ? (
        <p role="status" className="sr-only">
          {status}
        </p>
      ) : reply.phase === 'retrying' || slow ? (
        <p role="status" className="flex items-center gap-2 py-1 text-xs text-warning">
          <AlertTriangle className="size-3.5 shrink-0" />
          {status}
        </p>
      ) : writing ? (
        // Announced to assistive technology without repeating every chunk.
        <p role="status" className="sr-only">
          {status}
        </p>
      ) : (
        <div role="status">
          {working ? <ThinkingIndicator label="Working" icon={Hammer} /> : <ThinkingIndicator label={status.replace(/…/g, '')} />}
        </div>
      )}
    </div>
  )
}

/* ── One conversation ───────────────────────────────────────────────────── */

/** Header delete with the same two-step confirm as the sidebar; also reachable on touch screens. */
function DeleteConversationButton({ id, title, busy }: { id: number; title: string; busy: boolean }) {
  const { confirming, deleting, error, ask, cancel, confirm } = useDeleteConversation(id)
  if (confirming) {
    return (
      <div className="flex shrink-0 items-center gap-1 text-xs" role="group" aria-label="Confirm deletion">
        <span className="hidden text-muted-foreground sm:inline">Delete this conversation?</span>
        <Button type="button" variant="ghost" size="sm" className="h-7 text-danger hover:bg-danger/10 hover:text-danger" onClick={() => void confirm()} disabled={deleting}>
          {deleting && <Spinner />}
          Delete
        </Button>
        <Button type="button" variant="ghost" size="sm" className="h-7" onClick={cancel} disabled={deleting}>
          Cancel
        </Button>
      </div>
    )
  }
  return (
    <div className="flex shrink-0 items-center gap-2">
      {error && (
        <p role="alert" className="max-w-56 truncate text-2xs text-danger" title={error}>
          {error}
        </p>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 text-muted-foreground hover:text-danger"
        onClick={ask}
        disabled={busy}
        title={busy ? 'Wait for the reply to finish before deleting' : 'Delete conversation'}
        aria-label={`Delete ${title}`}
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  )
}

/** The sidebar holds only the latest conversations: an older one is asked for by itself. */
function useChannel(id: number, listed?: ConversationSummary['channel']) {
  const [fetched, setFetched] = useState<{ id: number; channel: ConversationSummary['channel'] }>()
  useEffect(() => {
    if (listed) return
    let stale = false
    // The server refuses the message if this fails.
    getConversation(id).then(found => !stale && setFetched({ id, channel: found?.channel }), () => {})
    return () => {
      stale = true
    }
  }, [id, listed])
  return listed ?? (fetched?.id === id ? fetched.channel : undefined)
}

function Conversation({ id }: { id: number }) {
  const { conversations } = useConversations()
  const { messages, turnParts, load, loadError, pending, failure, notice, dismissNotice, send, reload, stop, stopping } = useLiveConversation(id)
  const files = useMemo(() => conversationFiles(messages, turnParts, pending), [messages, turnParts, pending])
  const messageFiles = useMemo(() => filesByMessage(messages, turnParts), [messages, turnParts])
  const noModel = useAgentModelMissing(failure)
  const listed = conversations.find(item => item.id === id)
  const title = listed?.title ?? 'Conversation'
  const channel = useChannel(id, listed?.channel)

  // How many messages were already there: only one sent from now on moves the view. An anchor in the
  // history would be jumped to whenever rows are swapped.
  const loaded = useRef<number | null>(null)
  if (load !== 'ready') loaded.current = null
  else loaded.current ??= messages.length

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

  const error = failure && <TurnError message={failure} />
  // One list, keyed by position: the reply being written and the saved one are then the same row, and
  // a message that gets its server id is not remounted. Either would lose the reader's place.
  const rows = messages.map((message, i) => {
    const parts = message.role === 'assistant' ? (message.parts ?? partsFor(turnParts, messages, i)) : undefined
    return (
      <ReplyFilesProvider key={i} files={messageFiles.get(message.id) ?? NO_FILES}>
        <MessageScrollerItem id={`turn-${i}`} anchor={message.role === 'user' && loaded.current !== null && i >= loaded.current}>
          <Message message={toChatMessage(message)} onDecide={noop} body={parts && <ReplyParts parts={parts} />} attachments={listedAttachments(message)} />
          {!pending && i === messages.length - 1 && error}
        </MessageScrollerItem>
      </ReplyFilesProvider>
    )
  })
  if (pending) {
    // Files a reply names are copied when it is saved: until then they show as on their way.
    rows.push(
      <ReplyFilesProvider key={messages.length} files={files} waiting>
        <MessageScrollerItem id={`turn-${messages.length}`}>
          <PendingReplyView reply={pending} />
          {error}
        </MessageScrollerItem>
      </ReplyFilesProvider>,
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col" aria-labelledby="page-title" role="region">
      <PageHeader titleId="page-title" title={title} actions={<DeleteConversationButton id={id} title={title} busy={pending !== null} />} />

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <MessageScroller key={id}>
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
            {rows}
        </MessageScroller>
        <BrowserLive conversationId={id} steps={browserSteps(pending?.parts)} />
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
      {channel === 'telegram' ? (
        // Stopping needs the reply's task, which exists once the message was accepted.
        <TelegramReadOnly onStop={pending && pending.phase !== 'sending' ? () => void stop() : undefined} stopping={stopping} />
      ) : (
        <>
          {noModel && !pending && <NoModelNotice />}
          <Composer
            onSend={send}
            allowFiles
            allowVoice
            badge={<ModelBadges />}
            placeholder="Message your agent…"
            hint={HINT}
            busy={pending !== null || load !== 'ready' || noModel}
            busyHint={pending ? (pending.phase === 'approval' ? (pendingApproval(pending.parts)?.tool === 'ask_user' ? QUESTION_HINT : APPROVAL_HINT) : BUSY_HINT) : noModel ? NO_MODEL_HINT : undefined}
            // Stopping needs the reply's task, which exists once the message was accepted.
            onStop={pending && pending.phase !== 'sending' ? () => void stop() : undefined}
            stopping={stopping}
          />
        </>
      )}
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

  async function start(text: string, files: File[] = []) {
    if (busy) return false
    setBusy(true)
    setError('')
    let conversationId: number | null = null
    try {
      const title = titleFrom(text || files[0]?.name || 'Files')
      const conversation = await createConversation(title)
      conversationId = conversation.id
      add({ id: conversation.id, title, createdAt: conversation.created_at, updatedAt: new Date().toISOString() })
      await postMessageWithFiles(conversation.id, text, files)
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
        <Welcome onPick={text => void (noModel ? undefined : start(text))}>
          <SuggestionCards canRun={!noModel} />
        </Welcome>
      </div>
      {error && (
        <p role="alert" className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 px-4 text-xs text-danger">
          <AlertTriangle className="size-3.5 shrink-0" />
          {error}
        </p>
      )}
      {noModel && <NoModelNotice />}
      <Composer onSend={start} allowFiles allowVoice badge={<ModelBadges />} placeholder="Ask your agent anything…" hint={HINT} busy={busy || noModel} busyHint={busy ? 'Starting the conversation…' : noModel ? NO_MODEL_HINT : undefined} />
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

/** The composer's model controls: which model answers, and how hard it thinks. */
function ModelBadges() {
  return (
    <>
      <ModelPicker />
      <ReasoningEffortPicker />
    </>
  )
}
