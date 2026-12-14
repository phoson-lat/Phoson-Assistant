import { Fragment, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { AlertTriangle, Cpu, FolderOpen, Globe, Hammer, Loader2, Paperclip, RotateCw, Square, Trash2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { useSettingsDialog } from '@/features/settings/SettingsDialog'
import { useAgentModel } from '@/lib/agent-model'
import { ApiError, createConversation, getRecentInteractions, postMessage, uploadAttachment, type ApprovalView, type AttachmentView, type QuestionView, type ServerMessage } from '@/lib/api'
import { useConversations } from '@/lib/conversations'
import { useStickToBottom } from '@/lib/use-stick-to-bottom'
import type { ChatMessage } from '@/lib/sample-data'
import { ThinkingIndicator } from '@/components/thinking-indicator'
import { Composer, Message, TurnError, Welcome } from './chat-ui'
import { ModelPicker } from './ModelPicker'
import { ApprovalNotice, PendingInteractions, QuestionNotice } from './pending-interactions'
import { SandboxFilesPanel } from './sandbox-files'
import { useDeleteConversation } from './use-delete-conversation'
import type { ReplyPart } from './reply-parts'
import { ReplyParts } from './tool-ui'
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
  }
}

/**
 * The reply being generated, like Phoson-Desktop's streaming turn: "Thinking" until
 * text arrives, then the text itself rendered as Markdown as it streams.
 */
function PendingReplyView({ reply, onStop }: { reply: PendingReply; onStop?: () => void }) {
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
      {reply.phase === 'retrying' || slow ? (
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
      {onStop && (
        <div className="py-1">
          <Button type="button" variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground hover:text-foreground" onClick={onStop} aria-label="Stop generating">
            <Square className="size-3.5" />
            Stop
          </Button>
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
          {deleting && <Loader2 className="animate-spin" />}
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
        <p role="alert" className="max-w-56 truncate text-[0.68rem] text-danger" title={error}>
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

const formatBytes = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`)

function Conversation({ id }: { id: number }) {
  const { conversations } = useConversations()
  const { messages, turnParts, load, loadError, pending, failure, notice, dismissNotice, send, stop, reload } = useLiveConversation(id)
  const noModel = useAgentModelMissing(failure)
  const { scrollRef, contentRef, stick } = useStickToBottom<HTMLDivElement, HTMLDivElement>(load)
  const title = conversations.find(item => item.id === id)?.title ?? 'Conversation'
  const [pendingAttachments, setPendingAttachments] = useState<AttachmentView[]>([])
  const [attachError, setAttachError] = useState('')
  const [showFiles, setShowFiles] = useState(false)
  const [recentApprovals, setRecentApprovals] = useState<ApprovalView[]>([])
  const [recentQuestions, setRecentQuestions] = useState<QuestionView[]>([])

  useEffect(() => {
    let alive = true
    getRecentInteractions(id)
      .then(data => {
        if (!alive) return
        setRecentApprovals(data.approvals)
        setRecentQuestions(data.questions)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [id])

  const attachFiles = async (files: File[]) => {
    setAttachError('')
    for (const file of files) {
      try {
        const uploaded = await uploadAttachment(id, file)
        setPendingAttachments(list => [...list, uploaded])
      } catch (caught) {
        setAttachError(caught instanceof ApiError ? caught.message : `Could not upload ${file.name}.`)
      }
    }
  }

  const sendWithAttachments = async (text: string) => {
    const ok = await send(text, pendingAttachments)
    if (ok) setPendingAttachments([])
    return ok
  }

  // Your own message always brings the thread to its end; the reply then follows while you stay there.
  const lastRole = messages.at(-1)?.role
  useEffect(() => {
    if (lastRole === 'user') stick()
  }, [messages.length, lastRole, stick])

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
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
          aria-label="Sandbox files"
          aria-expanded={showFiles}
          title="Sandbox files"
          onClick={() => setShowFiles(value => !value)}
        >
          <FolderOpen className="size-3.5" />
        </Button>
        <DeleteConversationButton id={id} title={title} busy={pending !== null} />
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div ref={contentRef} className="mx-auto max-w-3xl space-y-6 px-4 py-6">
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
          {messages.map((message, i) => {
            const parts = message.role === 'assistant' ? partsFor(turnParts, messages, i) : undefined
            const settledApprovals = message.task_id ? recentApprovals.filter(item => item.task_id === message.task_id) : []
            const settledQuestions = message.task_id ? recentQuestions.filter(item => item.task_id === message.task_id) : []
            return (
              <Fragment key={message.id}>
                <Message
                  message={toChatMessage(message)}
                  onDecide={noop}
                  attachments={message.attachments}
                  body={parts && <ReplyParts parts={parts} />}
                />
                {settledApprovals.map(approval => (
                  <ApprovalNotice key={`recent-${approval.id}`} approval={approval} settled={approval.status === 'approved' ? 'approved' : 'rejected'} onDecide={async () => {}} />
                ))}
                {settledQuestions.map(question => (
                  <QuestionNotice
                    key={`recent-q-${question.id}`}
                    item={question}
                    busy={false}
                    selections={{}}
                    others={{}}
                    onToggle={() => {}}
                    onOther={() => {}}
                    onSubmit={async () => {}}
                    onCancel={async () => {}}
                    settledStatus={question.status === 'cancelled' ? 'cancelled' : 'answered'}
                  />
                ))}
              </Fragment>
            )
          })}
          {pending && <PendingReplyView reply={pending} onStop={() => void stop()} />}
          <PendingInteractions active={pending !== null} />
          {failure && <TurnError message={failure} />}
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
      {showFiles && (
        <div className="mx-auto w-full max-w-3xl px-4 pb-2">
          <SandboxFilesPanel onClose={() => setShowFiles(false)} />
        </div>
      )}
      {attachError && (
        <p role="alert" className="mx-auto mb-2 flex w-full max-w-3xl items-center gap-2 px-4 text-xs text-danger">
          <AlertTriangle className="size-3.5 shrink-0" />
          {attachError}
        </p>
      )}
      {pendingAttachments.length > 0 && (
        <div className="mx-auto flex w-full max-w-3xl flex-wrap gap-1.5 px-4 pb-2" aria-label="Attached files">
          {pendingAttachments.map(attachment => (
            <span key={attachment.id} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--dashboard-border)] bg-[var(--phoson-surface)] px-2.5 py-1 text-xs">
              <Paperclip className="size-3.5 text-muted-foreground" />
              <span className="max-w-40 truncate">{attachment.filename}</span>
              <span className="text-muted-foreground">{formatBytes(attachment.size_bytes)}</span>
              <button
                type="button"
                aria-label={`Remove ${attachment.filename}`}
                className="text-muted-foreground hover:text-foreground"
                onClick={() => setPendingAttachments(list => list.filter(item => item.id !== attachment.id))}
              >
                <X className="size-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}
      <Composer
        onSend={sendWithAttachments}
        onAttachFiles={files => void attachFiles(files)}
        badge={<ModelPicker />}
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
  const [pendingFiles, setPendingFiles] = useState<File[]>([])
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
      const attachmentIds: number[] = []
      for (const file of pendingFiles) attachmentIds.push((await uploadAttachment(conversation.id, file)).id)
      await postMessage(conversation.id, text, attachmentIds)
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
      {pendingFiles.length > 0 && (
        <div className="mx-auto flex w-full max-w-3xl flex-wrap gap-1.5 px-4 pb-2" aria-label="Attached files">
          {pendingFiles.map((file, index) => (
            <span key={`${file.name}-${index}`} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--dashboard-border)] bg-[var(--phoson-surface)] px-2.5 py-1 text-xs">
              <Paperclip className="size-3.5 text-muted-foreground" />
              <span className="max-w-40 truncate">{file.name}</span>
              <span className="text-muted-foreground">{formatBytes(file.size)}</span>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                className="text-muted-foreground hover:text-foreground"
                onClick={() => setPendingFiles(list => list.filter((_, i) => i !== index))}
              >
                <X className="size-3.5" />
              </button>
            </span>
          ))}
        </div>
      )}
      <Composer
        onSend={start}
        onAttachFiles={files => setPendingFiles(list => [...list, ...files])}
        badge={<ModelPicker />}
        placeholder="Ask your agent anything…"
        hint={HINT}
        busy={busy || noModel}
        busyHint={busy ? 'Starting the conversation…' : noModel ? NO_MODEL_HINT : undefined}
      />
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
