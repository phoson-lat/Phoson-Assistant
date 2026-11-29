import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { AlertTriangle, ArrowUp, Check, ChevronRight, Paperclip, Settings2, ShieldAlert, X } from 'lucide-react'

import { ChannelIcon } from '@/components/channel-icon'
import { PhosonLogo } from '@/components/phoson-logo'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { agentName, channelLabel, type ApprovalRequest, type ChatMessage, type Thread, type ToolCall } from '@/lib/sample-data'
import { useThreads } from '@/lib/threads'
import { cn } from '@/lib/utils'

/* ── Message rendering ───────────────────────────────────────────────────── */

/** Minimal inline formatting for sample text: **bold** and `code`. */
function RichText({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith('**') && part.endsWith('**')) return <strong key={i} className="font-semibold">{part.slice(2, -2)}</strong>
        if (part.startsWith('`') && part.endsWith('`'))
          return (
            <code key={i} className="rounded bg-[var(--phoson-surface-2)] px-1 py-0.5 font-mono text-[0.8em]">
              {part.slice(1, -1)}
            </code>
          )
        return <Fragment key={i}>{part}</Fragment>
      })}
    </>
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

type Decision = 'approved' | 'rejected'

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

function Message({ message, decision, onDecide }: { message: ChatMessage; decision?: Decision; onDecide: (id: string, decision: Decision) => void }) {
  if (message.role === 'user') {
    return (
      <div className="flex flex-col items-end gap-1">
        <div className="chat-bubble-user max-w-[85%] whitespace-pre-wrap sm:max-w-[76%]">{message.text}</div>
        <span className="px-1 text-[0.65rem] text-muted-foreground">{message.time}</span>
      </div>
    )
  }
  return (
    <div className="flex flex-col">
      {message.tools && <ToolGroup tools={message.tools} />}
      <div className="chat-bubble-agent mt-1 whitespace-pre-wrap text-[0.9375rem] leading-relaxed">
        <RichText text={message.text} />
      </div>
      {message.approval && <ApprovalCard approval={message.approval} decision={decision} onDecide={value => onDecide(message.approval!.id, value)} />}
      <span className="mt-1 text-[0.65rem] text-muted-foreground">{message.time}</span>
    </div>
  )
}

/* ── Composer (Desktop composer.tsx shell) ───────────────────────────────── */

function Composer({ thread, onSend }: { thread?: Thread; onSend: (text: string) => void }) {
  const [value, setValue] = useState('')
  const submit = () => {
    const text = value.trim()
    if (!text) return
    onSend(text)
    setValue('')
  }
  const hint =
    thread?.channel === 'telegram'
      ? 'Replies go to the original Telegram thread. Memory is shared across channels.'
      : 'Agents can make mistakes. Sensitive actions always ask for approval.'
  return (
    <div className="shrink-0 px-4 pb-4">
      <div className="dashboard-panel relative mx-auto max-w-3xl overflow-hidden rounded-2xl border p-2">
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
              submit()
            }
          }}
          placeholder={thread ? `Message ${agentName(thread.agentId)}…` : 'Ask your agents anything…'}
          className="min-h-11 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
        <div className="flex items-center justify-between gap-2 px-1 pt-1">
          <div className="flex min-w-0 items-center gap-1">
            <Button variant="ghost" size="icon" className="size-8 shrink-0 text-muted-foreground" aria-label="Attach file (coming soon)" title="Attach file (coming soon)" disabled>
              <Paperclip className="size-4" />
            </Button>
            {thread && (
              <span data-slot="badge" className="inline-flex items-center gap-1.5 py-0.5 text-[0.7rem]">
                <ChannelIcon channel={thread.channel} size={12} />
                {channelLabel[thread.channel]}
              </span>
            )}
          </div>
          <Button size="icon" className="size-8 shrink-0 rounded-full bg-violet text-white hover:bg-violet/90" aria-label="Send message" onClick={submit} disabled={!value.trim()}>
            <ArrowUp className="size-4" />
          </Button>
        </div>
      </div>
      <p className="mt-2 text-center text-[0.7rem] text-muted-foreground">{hint}</p>
    </div>
  )
}

/* ── Empty conversation (Desktop welcome.tsx) ────────────────────────────── */

const suggestions = ['Summarize my unread email', 'What is on my calendar today?', 'Review open pull requests', 'Draft a weekly status update']

function Welcome({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-6 px-6 text-center">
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
    </div>
  )
}

/* ── Page ────────────────────────────────────────────────────────────────── */

const PREVIEW_REPLY = 'This is a frontend preview, so no agent received your message. Once the backend is connected, replies will stream here.'

function nowLabel() {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export default function ChatPage() {
  const { threadId } = useParams()
  const navigate = useNavigate()
  const { threads, append, create, markRead } = useThreads()
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const scrollRef = useRef<HTMLDivElement>(null)
  const thread = threads.find(item => item.id === threadId)

  useEffect(() => {
    scrollRef.current?.scrollTo?.({ top: scrollRef.current.scrollHeight })
  }, [thread?.messages.length, threadId])

  useEffect(() => {
    if (threadId) markRead(threadId)
  }, [threadId, markRead])

  function send(text: string) {
    const time = nowLabel()
    const user: ChatMessage = { id: crypto.randomUUID(), role: 'user', text, time }
    const reply: ChatMessage = { id: crypto.randomUUID(), role: 'agent', text: PREVIEW_REPLY, time }
    if (thread) return append(thread.id, [user, reply])
    const created: Thread = { id: `local-${Date.now()}`, title: text.length > 40 ? `${text.slice(0, 40)}…` : text, channel: 'web', agentId: 'research', updated: 'Just now', messages: [user, reply] }
    create(created)
    navigate(`/chat/${created.id}`)
  }

  let content: ReactNode
  if (threadId && !thread) {
    content = (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
        <p className="text-sm font-medium">Conversation not found</p>
        <Link to="/chat" className="text-xs text-violet-soft hover:underline">
          Back to conversations
        </Link>
      </div>
    )
  } else if (thread) {
    content = (
      <>
        <div className="flex items-center gap-2 border-b border-[var(--dashboard-border)] px-4 py-2.5">
          <ChannelIcon channel={thread.channel} size={18} />
          <div className="min-w-0 flex-1">
            <h1 id="page-title" className="truncate text-sm font-medium">
              {thread.title}
            </h1>
            <p className="truncate text-xs text-muted-foreground">
              {agentName(thread.agentId)} · {channelLabel[thread.channel]} thread
            </p>
          </div>
        </div>
        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
          <div key={thread.id} className="phoson-stagger mx-auto max-w-3xl space-y-6 px-4 py-6">
            {thread.messages.map(message => (
              <Message key={message.id} message={message} decision={message.role === 'agent' && message.approval ? decisions[message.approval.id] : undefined} onDecide={(id, value) => setDecisions(map => ({ ...map, [id]: value }))} />
            ))}
          </div>
        </div>
      </>
    )
  } else {
    content = <Welcome onPick={send} />
  }

  return (
    <div className="flex h-full min-h-0 flex-col" aria-labelledby="page-title" role="region">
      {content}
      {(!threadId || thread) && <Composer thread={thread} onSend={send} />}
    </div>
  )
}
