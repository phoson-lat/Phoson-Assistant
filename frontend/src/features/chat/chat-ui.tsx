import { useRef, useState, type ReactNode } from 'react'
import { AlertCircle, AlertTriangle, ArrowUp, Check, ChevronRight, Copy, Paperclip, Settings2, ShieldAlert, Square, X } from 'lucide-react'

import { Markdown } from '@/components/markdown'
import { PhosonLogo } from '@/components/phoson-logo'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import type { Attachment } from '@/lib/api'
import type { ApprovalRequest, ChatMessage, ToolCall } from '@/lib/sample-data'
import { useThrottledValue } from '@/lib/use-throttled-value'
import { describeFailure } from '@/lib/task-stream'
import { cn } from '@/lib/utils'
import { AttachmentPreview, PendingFiles, addFiles } from './attachments'
import { UsageChip } from './usage-chip'
import { MicButton, ReadAloud } from './voice'

/* Chat building blocks shared by the live chat and the sample-data preview. */

/* ── Message rendering ───────────────────────────────────────────────────── */

/**
 * One block of agent text as Markdown. While streaming, re-rendering is throttled
 * (~140 ms) so each chunk does not re-parse the whole reply; the final text is exact.
 */
export function TextBlock({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const shown = useThrottledValue(text, streaming)
  return (
    <div className="text-[0.9375rem] text-foreground">
      <Markdown content={shown} streaming={streaming} />
    </div>
  )
}

/** A small per-message action shown on hover or focus (Phoson-Desktop's MessageAction). */
function MessageAction({ icon: Icon, label, onClick }: { icon: typeof Copy; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors dashboard-hover hover:text-foreground"
    >
      <Icon className="size-3.5" />
    </button>
  )
}

/** Copy with a short confirmation. */
function CopyAction({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <MessageAction
      icon={copied ? Check : Copy}
      label={copied ? 'Copied' : label}
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => {
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          })
          .catch(() => {})
      }}
    />
  )
}

/** Hidden until the message is hovered or focused, like Phoson-Desktop. */
const ACTIONS_ROW = 'flex items-center gap-0.5 opacity-0 transition-opacity focus-within:opacity-100 group-hover/msg:opacity-100'

/** A failed reply, shown apart from the content: the error is not text from the model. */
export function TurnError({ message }: { message: string }) {
  return (
    <div role="alert" className="mt-2 flex items-start gap-2 rounded-lg border border-danger/35 bg-danger/[0.07] px-3 py-2 text-xs">
      <AlertCircle className="mt-px size-3.5 shrink-0 text-danger" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-danger">The reply failed</p>
        <p className="mt-0.5 break-words text-muted-foreground">{message}</p>
      </div>
    </div>
  )
}

/** Collapsible tool-call group, following Desktop's message.tsx rows. */
function ToolGroup({ tools }: { tools: ToolCall[] }) {
  const [open, setOpen] = useState(false)
  const failed = tools.some(tool => tool.status === 'error')
  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs dashboard-hover"
      >
        <ChevronRight className={cn('size-3 text-muted-foreground transition-transform', open && 'rotate-90')} />
        <Settings2 className="size-3 shrink-0 text-muted-foreground" />
        <span className="shrink-0">{tools.length === 1 ? '1 tool call' : `${tools.length} tool calls`}</span>
        <span className="min-w-0 truncate font-mono text-[0.7rem] text-muted-foreground">{tools.map(tool => tool.name).join(', ')}</span>
        {failed ? <AlertTriangle className="ml-auto size-3 text-danger" /> : <Check className="ml-auto size-3 text-success" />}
      </button>
      {open && (
        <div className="ml-3 border-l border-[var(--dashboard-border)] pl-1">
          {tools.map((tool, i) => (
            <div key={i} className="flex items-center gap-2 px-2 py-1 text-xs">
              <span className="shrink-0">{tool.name}</span>
              <span className="min-w-0 truncate font-mono text-[0.7rem] text-muted-foreground">{tool.detail}</span>
              <span className="ml-auto shrink-0 font-mono text-[0.7rem] text-muted-foreground">{tool.duration}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export type Decision = 'approved' | 'rejected'

function ApprovalCard({ approval, decision, onDecide }: { approval: ApprovalRequest; decision?: Decision; onDecide: (decision: Decision) => void }) {
  return (
    <div className="mt-3 rounded-[var(--radius)] border border-[var(--dashboard-accent-border)] bg-[var(--phoson-surface)] p-3">
      <div className="flex items-start gap-2.5">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-medium">Approval required</p>
            <span data-slot="badge" className="py-0.5 text-[0.65rem]">
              {approval.risk} risk
            </span>
          </div>
          <p className="mt-1 text-[0.8125rem]">{approval.action}</p>
          <p className="mt-0.5 break-words text-xs text-muted-foreground">{approval.detail}</p>
        </div>
      </div>
      <div className="mt-3 flex items-center justify-end gap-2">
        {decision ? (
          <p className={cn('flex items-center gap-1.5 text-xs', decision === 'approved' ? 'text-success' : 'text-muted-foreground')} role="status">
            {decision === 'approved' ? <Check className="size-3.5" /> : <X className="size-3.5" />}
            {decision === 'approved' ? 'Approved (preview — nothing was sent)' : 'Rejected'}
          </p>
        ) : (
          <>
            <Button variant="ghost" size="sm" onClick={() => onDecide('rejected')}>
              Reject
            </Button>
            <Button size="sm" onClick={() => onDecide('approved')}>
              Approve
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

/** One turn of the thread, laid out like Phoson-Desktop's MessageRow. */
export function Message({
  message,
  decision,
  onDecide,
  body,
  attachments,
}: {
  message: ChatMessage
  decision?: Decision
  onDecide: (id: string, decision: Decision) => void
  /** Replaces the agent's tools and text, e.g. with ordered reply parts. */
  body?: ReactNode
  /** Files the user attached to this turn, or that the agent shared with its reply. */
  attachments?: Attachment[]
}) {
  if (message.role === 'user') {
    return (
      <div className="group/msg flex flex-col items-end gap-1">
        {message.text && <div className="chat-bubble-user max-w-[85%] whitespace-pre-wrap sm:max-w-[76%]">{message.text}</div>}
        {attachments && attachments.length > 0 && (
          <div className="flex max-w-[85%] flex-col items-end gap-1.5 sm:max-w-[76%]">
            {attachments.map(attachment => (
              <AttachmentPreview key={attachment.id} attachment={attachment} />
            ))}
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <div className={ACTIONS_ROW}>
            <CopyAction text={message.text} label="Copy your message" />
          </div>
          <span className="px-1 text-[0.65rem] text-muted-foreground">{message.time}</span>
        </div>
      </div>
    )
  }
  // Agent turns have no bubble: tool calls, then the reply as Markdown.
  return (
    <div className="group/msg flex flex-col">
      {body ?? (
        <>
          {message.tools && <ToolGroup tools={message.tools} />}
          {message.text && <TextBlock text={message.text} />}
        </>
      )}
      {attachments && attachments.length > 0 && (
        <div aria-label="Files from the agent" className="my-2 flex flex-wrap items-start gap-2">
          {attachments.map(attachment => (
            <AttachmentPreview key={attachment.id} attachment={attachment} />
          ))}
        </div>
      )}
      {message.approval && <ApprovalCard approval={message.approval} decision={decision} onDecide={value => onDecide(message.approval!.id, value)} />}
      {message.failure && <TurnError message={describeFailure('stopped_after_tools', message.failure)} />}
      <div className="mt-1 flex items-center gap-1.5">
        <span className="text-[0.65rem] text-muted-foreground">{message.time}</span>
        {message.usage && message.usage.calls > 0 && <UsageChip usage={message.usage} />}
        {message.stopped && (
          <span className="inline-flex items-center gap-1 rounded-full border border-[var(--dashboard-border)] px-1.5 py-px text-[0.62rem] text-muted-foreground">
            <Square className="size-2 fill-current" aria-hidden />
            Stopped
          </span>
        )}
        <div className={ACTIONS_ROW}>
          <CopyAction text={message.text} label="Copy response" />
          {message.text && <ReadAloud text={message.text} />}
        </div>
      </div>
    </div>
  )
}

/* ── Composer (Desktop composer.tsx shell) ───────────────────────────────── */

export function Composer({
  onSend,
  placeholder,
  hint,
  badge,
  busy = false,
  busyHint,
  onStop,
  stopping = false,
  allowFiles = false,
  allowVoice = false,
}: {
  /** Return false to keep the text and files in the box (for example when sending failed). */
  onSend: (text: string, files: File[]) => boolean | void | Promise<boolean | void>
  placeholder: string
  hint: string
  badge?: ReactNode
  /** While true, typing works but sending waits (one reply at a time). */
  busy?: boolean
  busyHint?: string
  /** When set, a Stop button replaces Send while the reply is being generated. */
  onStop?: () => void
  stopping?: boolean
  /** Enables attaching files with the paperclip, drag and drop, or paste. */
  allowFiles?: boolean
  /** Shows the microphone to dictate a message. */
  allowVoice?: boolean
}) {
  const [value, setValue] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [fileProblem, setFileProblem] = useState('')
  const [dragging, setDragging] = useState(false)
  const [sending, setSending] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const attach = (incoming: File[]) => {
    if (!allowFiles || !incoming.length) return
    const next = addFiles(files, incoming)
    setFiles(next.files)
    setFileProblem(next.problem)
  }
  const ready = (value.trim() || files.length > 0) && !busy && !sending
  const submit = async () => {
    const text = value.trim()
    if (!ready) return
    setSending(true)
    try {
      const result = onSend(text, files)
      // Synchronous senders (the preview) clear at once; async ones once the server accepted it.
      const sent = result instanceof Promise ? await result : result
      if (sent !== false) {
        setValue('')
        setFiles([])
        setFileProblem('')
      }
    } finally {
      setSending(false)
    }
  }
  return (
    <div className="shrink-0 px-4 pb-4">
      <div
        className="dashboard-panel relative mx-auto max-w-3xl overflow-hidden rounded-2xl border p-2"
        onDragOver={event => {
          if (!allowFiles || !event.dataTransfer.types.includes('Files')) return
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false)
        }}
        onDrop={event => {
          if (!allowFiles) return
          event.preventDefault()
          setDragging(false)
          attach(Array.from(event.dataTransfer.files))
        }}
      >
        {dragging && (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-2xl border-2 border-dashed border-violet bg-[var(--phoson-surface)]/90 text-xs font-medium">
            Drop files to attach
          </div>
        )}
        <PendingFiles files={files} onRemove={index => setFiles(list => list.filter((_, i) => i !== index))} disabled={sending} />
        <label htmlFor="composer" className="sr-only">
          Message
        </label>
        <Textarea
          id="composer"
          value={value}
          onChange={event => setValue(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              void submit()
            }
          }}
          onPaste={event => {
            const pasted = Array.from(event.clipboardData?.files ?? [])
            if (allowFiles && pasted.length) {
              event.preventDefault()
              attach(pasted)
            }
          }}
          placeholder={placeholder}
          className="min-h-11 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
        <div className="flex items-center justify-between gap-2 px-1 pt-1">
          <div className="flex min-w-0 items-center gap-1">
            {allowFiles ? (
              <>
                <input
                  ref={picker}
                  type="file"
                  multiple
                  hidden
                  aria-label="Choose files"
                  onChange={event => {
                    attach(Array.from(event.target.files ?? []))
                    event.target.value = ''
                  }}
                />
                <Button variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground" aria-label="Attach files" title="Attach files (up to 10 MB each)" onClick={() => picker.current?.click()} disabled={sending}>
                  <Paperclip className="size-4" />
                </Button>
              </>
            ) : (
              <Button variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground" aria-label="Attach file (coming soon)" title="Attach file (coming soon)" disabled>
                <Paperclip className="size-4" />
              </Button>
            )}
            {allowVoice && (
              <MicButton
                disabled={sending}
                onProblem={setFileProblem}
                onText={text => setValue(current => (current.trim() ? `${current.trimEnd()} ${text}` : text))}
              />
            )}
            {badge}
          </div>
          {onStop ? (
            <Button
              size="icon"
              variant="outline"
              className="size-8 shrink-0 rounded-full"
              aria-label="Stop reply"
              title="Stop reply"
              onClick={onStop}
              disabled={stopping}
            >
              <Square className="size-3 fill-current" />
            </Button>
          ) : (
            <Button
              size="icon"
              className="size-8 shrink-0 rounded-full bg-violet text-white hover:bg-violet/90"
              aria-label="Send message"
              title={busy ? busyHint : undefined}
              onClick={() => void submit()}
              disabled={!ready}
            >
              <ArrowUp className="size-4" />
            </Button>
          )}
        </div>
      </div>
      {fileProblem && (
        <p role="alert" className="mx-auto mt-2 max-w-3xl text-center text-[0.7rem] text-danger">
          {fileProblem}
        </p>
      )}
      <p className="mt-2 text-center text-[0.7rem] text-muted-foreground">{sending && files.length ? 'Uploading files…' : busy && busyHint ? busyHint : hint}</p>
    </div>
  )
}

/* ── Empty conversation (Desktop welcome.tsx) ────────────────────────────── */

const suggestions = ['Summarize my unread email', 'What is on my calendar today?', 'Review open pull requests', 'Draft a weekly status update']

export function Welcome({ onPick, children }: { onPick: (text: string) => void; children?: ReactNode }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-6 px-6 py-6 text-center">
      <PhosonLogo size={64} animated showText={false} className="phoson-pop" />
      <div className="space-y-2">
        <h1 id="page-title" className="text-xl font-semibold tracking-tight">
          What should your agents work on?
        </h1>
        <p className="max-w-md text-sm text-muted-foreground">
          Start a conversation on the web or continue one from <span className="text-violet-soft">Telegram</span>. Memory is shared across channels.
        </p>
      </div>
      <div className="phoson-stagger grid w-full max-w-lg grid-cols-1 gap-2 sm:grid-cols-2">
        {suggestions.map(text => (
          <button
            key={text}
            type="button"
            onClick={() => onPick(text)}
            className="dashboard-panel rounded-xl border px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:text-foreground"
          >
            {text}
          </button>
        ))}
      </div>
      {children}
    </div>
  )
}
