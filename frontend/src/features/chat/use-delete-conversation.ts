import { useCallback, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { useConversations } from '@/lib/conversations'

/** How long a failed delete keeps its message on screen. */
const ERROR_MS = 5000

/**
 * Two-step delete for one conversation, like Phoson-Desktop's session list:
 * ask, then confirm. Deleting the open conversation returns to a new chat.
 */
export function useDeleteConversation(id: number) {
  const { destroy } = useConversations()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!error) return
    const timer = window.setTimeout(() => setError(''), ERROR_MS)
    return () => window.clearTimeout(timer)
  }, [error])

  const ask = useCallback(() => {
    setError('')
    setConfirming(true)
  }, [])

  const cancel = useCallback(() => setConfirming(false), [])

  const confirm = useCallback(async () => {
    setDeleting(true)
    try {
      await destroy(id)
      if (pathname === `/chat/${id}`) navigate('/chat', { replace: true })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not delete the conversation.')
      setConfirming(false)
    } finally {
      setDeleting(false)
    }
  }, [destroy, id, navigate, pathname])

  return { confirming, deleting, error, ask, cancel, confirm }
}
