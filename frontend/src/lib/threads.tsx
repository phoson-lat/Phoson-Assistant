import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

import { threads as sampleThreads, type ChatMessage, type Thread } from '@/lib/sample-data'

/*
 * In-memory conversation list shared by the sidebar and the chat screen.
 * Preview only: nothing is persisted or sent to the backend.
 */

type ThreadsContextValue = {
  threads: Thread[]
  append: (threadId: string, messages: ChatMessage[]) => void
  create: (thread: Thread) => void
  markRead: (threadId: string) => void
}

const ThreadsContext = createContext<ThreadsContextValue | null>(null)

export function ThreadsProvider({ children, initial = sampleThreads }: { children: ReactNode; initial?: Thread[] }) {
  const [threads, setThreads] = useState<Thread[]>(initial)

  const append = useCallback((threadId: string, messages: ChatMessage[]) => {
    setThreads(list => {
      const thread = list.find(item => item.id === threadId)
      if (!thread) return list
      // Most recent conversation first, like the Desktop session list.
      const updated = { ...thread, updated: 'Just now', messages: [...thread.messages, ...messages] }
      return [updated, ...list.filter(item => item.id !== threadId)]
    })
  }, [])

  const create = useCallback((thread: Thread) => setThreads(list => [thread, ...list]), [])

  const markRead = useCallback((threadId: string) => {
    setThreads(list => (list.some(item => item.id === threadId && item.unread) ? list.map(item => (item.id === threadId ? { ...item, unread: false } : item)) : list))
  }, [])

  const value = useMemo(() => ({ threads, append, create, markRead }), [threads, append, create, markRead])
  return <ThreadsContext.Provider value={value}>{children}</ThreadsContext.Provider>
}

export function useThreads() {
  const value = useContext(ThreadsContext)
  if (!value) throw new Error('useThreads must be used inside ThreadsProvider')
  return value
}
