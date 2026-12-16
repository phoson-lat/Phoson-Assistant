import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'

import { getAgentModel, setAgentModel, type AgentModel } from '@/lib/api'
import type { ReasoningEffort } from '@/lib/reasoning'
import { useSession } from '@/lib/session'

/*
 * The model the agent answers with, shared by the composer's picker and the chat's
 * "no model yet" notice. It belongs to the user, not to a conversation: the server
 * keeps one selection (/users/me/agent/model) that applies to the next replies everywhere.
 */

type AgentModelValue = {
  /** undefined while loading or when it could not be read; null when none is chosen. */
  model: AgentModel | null | undefined
  refresh: () => void
  choose: (connectionId: number, model: string) => Promise<AgentModel>
  /** How hard the chosen model thinks; null leaves it to the model. */
  chooseEffort: (effort: ReasoningEffort | null) => Promise<AgentModel>
}

const AgentModelContext = createContext<AgentModelValue | null>(null)

export function AgentModelProvider({ children }: { children: ReactNode }) {
  const { user } = useSession()
  const [model, setModel] = useState<AgentModel | null | undefined>(undefined)

  const refresh = useCallback(() => {
    if (!user) return setModel(undefined)
    getAgentModel()
      .then(setModel)
      // Unknown is not "none": let the server decide when a reply is sent.
      .catch(() => setModel(undefined))
  }, [user])

  useEffect(refresh, [refresh])

  const choose = useCallback(async (connectionId: number, name: string) => {
    const saved = await setAgentModel(connectionId, name)
    setModel(saved)
    return saved
  }, [])

  const chooseEffort = useCallback(async (effort: ReasoningEffort | null) => {
    if (!model) throw new Error('No agent model is chosen')
    const saved = await setAgentModel(model.provider_connection_id, model.model, effort)
    setModel(saved)
    return saved
  }, [model])

  const value = useMemo(() => ({ model, refresh, choose, chooseEffort }), [model, refresh, choose, chooseEffort])
  return <AgentModelContext.Provider value={value}>{children}</AgentModelContext.Provider>
}

export function useAgentModel() {
  const value = useContext(AgentModelContext)
  if (!value) throw new Error('useAgentModel must be used inside AgentModelProvider')
  return value
}
