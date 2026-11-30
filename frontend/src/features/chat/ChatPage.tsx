import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { ChannelIcon } from '@/components/channel-icon'
import { agentName, channelLabel, type ChatMessage, type Thread } from '@/lib/sample-data'
import { useSession } from '@/lib/session'
import { useThreads } from '@/lib/threads'
import { useStickToBottom } from '@/lib/use-stick-to-bottom'
import { Composer, Message, Welcome, type Decision } from './chat-ui'
import { LiveChat } from './LiveChat'

/** Signed-in people talk to the real agent; the development preview keeps the sample conversations. */
export default function ChatPage() {
  const { user } = useSession()
  return user ? <LiveChat /> : <PreviewChat />
}

/* ── Page ────────────────────────────────────────────────────────────────── */

const PREVIEW_REPLY = 'This is a frontend preview, so no agent received your message. Once the backend is connected, replies will stream here.'

function nowLabel() {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** The sample-data chat shown in the development preview, when nobody is signed in. */
function PreviewChat() {
  const { threadId } = useParams()
  const navigate = useNavigate()
  const { threads, append, create, markRead } = useThreads()
  const [decisions, setDecisions] = useState<Record<string, Decision>>({})
  const thread = threads.find(item => item.id === threadId)
  const { scrollRef, contentRef, stick } = useStickToBottom<HTMLDivElement, HTMLDivElement>(thread?.id)

  useEffect(() => {
    stick()
  }, [thread?.messages.length, threadId, stick])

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
          <div key={thread.id} ref={contentRef} className="phoson-stagger mx-auto max-w-3xl space-y-6 px-4 py-6">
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
      {(!threadId || thread) && (
        <Composer
          onSend={send}
          placeholder={thread ? `Message ${agentName(thread.agentId)}…` : 'Ask your agents anything…'}
          hint={thread?.channel === 'telegram' ? 'Replies go to the original Telegram thread. Memory is shared across channels.' : 'Agents can make mistakes. Sensitive actions always ask for approval.'}
          badge={
            thread && (
              <span data-slot="badge" className="inline-flex items-center gap-1.5 py-0.5 text-[0.7rem]">
                <ChannelIcon channel={thread.channel} size={12} />
                {channelLabel[thread.channel]}
              </span>
            )
          }
        />
      )}
    </div>
  )
}
