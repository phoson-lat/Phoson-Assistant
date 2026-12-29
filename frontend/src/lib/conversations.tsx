import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

import { ApiError, deleteConversation, listConversations } from '@/lib/api'
import { useSession } from '@/lib/session'

/*
 * The signed-in user's conversations for the sidebar.
 * The server's list, kept in this browser so it shows at once and survives being offline.
 */

export type ConversationEntry = {
  id: number
  title: string
  /** ISO timestamps. */
  createdAt: string
  updatedAt: string
  /** Web when unknown. */
  channel?: 'web' | 'telegram' | 'auto'
}

type ConversationsValue = {
  conversations: ConversationEntry[]
  add: (entry: ConversationEntry) => void
  /** Moves a conversation to the top after activity. */
  touch: (id: number) => void
  /** Forgets a conversation the server no longer knows. */
  remove: (id: number) => void
  /**
   * Deletes a conversation on the server and forgets it. Rejects with a readable
   * message when a reply is still being generated; an unknown one counts as deleted.
   */
  destroy: (id: number) => Promise<void>
}

const ConversationsContext = createContext<ConversationsValue | null>(null)

const storageKey = (userId: number) => `phoson.conversations.${userId}`

function read(userId: number | undefined): ConversationEntry[] {
  if (userId === undefined) return []
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey(userId)) ?? '[]') as unknown
    return Array.isArray(parsed) ? parsed.filter((item): item is ConversationEntry => typeof item?.id === 'number' && typeof item?.title === 'string') : []
  } catch {
    return []
  }
}

const byRecent = (a: ConversationEntry, b: ConversationEntry) => b.updatedAt.localeCompare(a.updatedAt)

export function ConversationsProvider({ children }: { children: ReactNode }) {
  const { user } = useSession()
  const userId = user?.id
  const [conversations, setConversations] = useState<ConversationEntry[]>(() => read(userId))

  // Another account signed in on this browser gets its own list.
  useEffect(() => setConversations(read(userId)), [userId])
  // Created here and perhaps not yet in the server's answer.
  const added = useRef(new Set<number>())

  const update = useCallback(
    (change: (list: ConversationEntry[]) => ConversationEntry[]) =>
      setConversations(list => {
        const next = change(list).sort(byRecent)
        if (userId !== undefined) {
          try {
            localStorage.setItem(storageKey(userId), JSON.stringify(next))
          } catch {
            // Without storage the list lasts until the page reloads.
          }
        }
        return next
      }),
    [userId],
  )

  const add = useCallback((entry: ConversationEntry) => {
    added.current.add(entry.id)
    update(list => [entry, ...list.filter(item => item.id !== entry.id)])
  }, [update])
  const touch = useCallback((id: number) => update(list => list.map(item => (item.id === id ? { ...item, updatedAt: new Date().toISOString() } : item))), [update])
  const remove = useCallback((id: number) => {
    added.current.delete(id)
    update(list => list.filter(item => item.id !== id))
  }, [update])

  // Conversations started elsewhere (another browser, Telegram, the agent itself) show up too.
  useEffect(() => {
    if (userId === undefined) return
    let stale = false
    const sync = () => {
      if (document.visibilityState === 'hidden') return
      listConversations().then(
        answer => {
          if (stale || !Array.isArray(answer)) return
          // Anything else would break the sorting, and with it the whole app.
          const server = answer.filter(item => typeof item?.id === 'number' && typeof item?.updated_at === 'string')
          const known = new Set(server.map(item => item.id))
          update(list => [
            ...server.map(item => ({ id: item.id, title: item.title || 'Conversation', createdAt: item.created_at, updatedAt: item.updated_at, channel: item.channel })),
            ...list.filter(item => !known.has(item.id) && added.current.has(item.id)),
          ])
        },
        () => {}, // The list kept in this browser stays.
      )
    }
    sync()
    const timer = window.setInterval(sync, 60_000)
    window.addEventListener('focus', sync)
    return () => {
      stale = true
      window.clearInterval(timer)
      window.removeEventListener('focus', sync)
    }
  }, [userId, update])

  const destroy = useCallback(
    async (id: number) => {
      try {
        await deleteConversation(id)
      } catch (error) {
        if (error instanceof ApiError && error.status === 409) throw new Error('The agent is still replying. Delete it when the reply finishes.')
        // Already gone on the server: forgetting it here is all that is left to do.
        if (!(error instanceof ApiError && error.status === 404)) throw error
      }
      remove(id)
    },
    [remove],
  )

  const value = useMemo(() => ({ conversations, add, touch, remove, destroy }), [conversations, add, touch, remove, destroy])
  return <ConversationsContext.Provider value={value}>{children}</ConversationsContext.Provider>
}

export function useConversations() {
  const value = useContext(ConversationsContext)
  if (!value) throw new Error('useConversations must be used inside ConversationsProvider')
  return value
}

/** "Just now", "5 min ago", "14:05", "Yesterday", "Mon" or a date, like the sample threads. */
export function relativeTime(iso: string, now = new Date()) {
  const date = new Date(iso)
  const minutes = Math.round((now.getTime() - date.getTime()) / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes} min ago`
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  if (date >= startOfToday) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const days = Math.ceil((startOfToday.getTime() - date.getTime()) / 86_400_000)
  if (days <= 1) return 'Yesterday'
  if (days < 7) return date.toLocaleDateString([], { weekday: 'short' })
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
}
