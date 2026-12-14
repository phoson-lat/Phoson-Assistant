import { useEffect, useState } from 'react'
import { Check, ChevronDown, CircleAlert, Loader2, PenLine, Settings2 } from 'lucide-react'

import { ProviderLogo } from '@/components/provider-logo'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useSettingsDialog } from '@/features/settings/SettingsDialog'
import { useAgentModel } from '@/lib/agent-model'
import { ApiError, listProviderConnections, listProviderModels, type ProviderConnection, type ProviderModel } from '@/lib/api'
import { cn } from '@/lib/utils'

/*
 * The composer's model picker, after Phoson-Desktop's ModelPicker: a searchable list
 * fetched live when opened, grouped here by provider account. The choice is the
 * agent's model (one per user), so it applies to the next replies in every conversation.
 */

type Group = { connection: ProviderConnection; models: ProviderModel[]; status: 'loading' | 'ready' | 'unsupported' | 'error' }

/** Model ids are often "vendor/model"; the last part reads best in the composer. */
const shortName = (id: string) => id.split('/').pop() ?? id

/**
 * Last model list seen per account. The server stores only the agent's model ID, so
 * the composer looks its display name up here; opening the picker refreshes it.
 */
const modelCache = new Map<number, ProviderModel[]>()

/** The current model's display name, from its account's list; the ID until known. */
function useModelName(connectionId: number | undefined, modelId: string | undefined) {
  const [, setVersion] = useState(0)
  useEffect(() => {
    if (connectionId === undefined || modelCache.has(connectionId)) return
    let cancelled = false
    listProviderModels(connectionId)
      .then(models => {
        modelCache.set(connectionId, models)
        if (!cancelled) setVersion(version => version + 1)
      })
      // Without the list the ID is still a correct label.
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [connectionId])
  if (connectionId === undefined || !modelId) return undefined
  return modelCache.get(connectionId)?.find(model => model.id === modelId)?.name
}

export function ModelPicker() {
  const { model: current, choose } = useAgentModel()
  const { open: openSettings } = useSettingsDialog()
  const [open, setOpen] = useState(false)
  const [groups, setGroups] = useState<Group[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [query, setQuery] = useState('')
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState('')

  // Fetched on every open so the list is never stale; the previous one stays until it arrives.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    const update = (id: number, changes: Partial<Group>) => setGroups(list => list?.map(group => (group.connection.id === id ? { ...group, ...changes } : group)) ?? list)
    setLoadError('')
    setError('')
    setQuery('')
    listProviderConnections()
      .then(connections => {
        if (cancelled) return
        setGroups(connections.map(connection => ({ connection, models: [], status: 'loading' })))
        connections.forEach(connection => {
          listProviderModels(connection.id)
            .then(models => {
              modelCache.set(connection.id, models)
              if (!cancelled) update(connection.id, { models, status: 'ready' })
            })
            .catch((cause: unknown) => !cancelled && update(connection.id, { status: cause instanceof ApiError && cause.status === 501 ? 'unsupported' : 'error' }))
        })
      })
      .catch((cause: unknown) => !cancelled && setLoadError(cause instanceof Error ? cause.message : 'Could not load your providers.'))
    return () => {
      cancelled = true
    }
  }, [open])

  async function select(connection: ProviderConnection, modelId: string) {
    const key = `${connection.id}/${modelId}`
    setSaving(key)
    setError('')
    try {
      await choose(connection.id, modelId)
      setOpen(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not change the model.')
    } finally {
      setSaving(null)
    }
  }

  function manage() {
    setOpen(false)
    openSettings('models')
  }

  const typed = query.trim()
  const modelName = useModelName(current?.provider_connection_id, current?.model)
  const label = current ? (modelName ?? shortName(current.model)) : current === null ? 'Choose a model' : 'Model'

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex max-w-[11rem] min-w-0 items-center gap-1.5 rounded-md border border-transparent px-2 py-1 text-xs transition-colors hover:border-[var(--dashboard-border)] sm:max-w-[16rem]"
          title={current ? `Agent model: ${modelName ? `${modelName} (${current.model})` : current.model} via ${current.provider_connection_name}` : 'Choose the agent model'}
          aria-label={current ? `Agent model: ${label}. Change model` : 'Choose the agent model'}
        >
          {current ? (
            <ProviderLogo id={current.provider} size={14} className="text-muted-foreground" />
          ) : (
            <span className={cn('size-1.5 shrink-0 rounded-full', current === null ? 'bg-warning' : 'bg-violet')} />
          )}
          <span className="truncate text-foreground">{label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(22rem,calc(100vw-2rem))] p-0">
        {/* cmdk filters by each item's value; the "use this ID" items include the query so they always match. */}
        <Command>
          <CommandInput placeholder="Search models or type an ID…" value={query} onValueChange={setQuery} />
          <p className="border-b border-[var(--dashboard-border)] px-3 py-1.5 text-[0.65rem] text-muted-foreground">Applies to the agent's next replies in every conversation.</p>
          {error && (
            <p role="alert" className="flex items-start gap-1.5 px-3 pt-2 text-[0.7rem] text-danger">
              <CircleAlert className="mt-px size-3 shrink-0" />
              {error}
            </p>
          )}
          <CommandList className="max-h-80">
            {loadError ? (
              <p role="alert" className="p-3 text-xs text-danger">
                {loadError}
              </p>
            ) : groups === null ? (
              <p role="status" className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
                <Loader2 className="size-3.5 animate-spin" />
                Loading providers…
              </p>
            ) : groups.length === 0 ? (
              <p className="p-3 text-xs text-muted-foreground">No providers yet. Add one to choose a model.</p>
            ) : (
              <>
                <CommandEmpty>No models match.</CommandEmpty>
                {groups.map(({ connection, models, status }) => (
                  <CommandGroup
                    key={connection.id}
                    heading={
                      <span className="flex items-center gap-1.5">
                        <ProviderLogo id={connection.provider} size={12} />
                        {connection.name}
                      </span>
                    }
                  >
                    {status === 'loading' && (
                      <div role="status" className="flex items-center gap-2 px-2 py-1.5 text-xs text-muted-foreground">
                        <Loader2 className="size-3 animate-spin" />
                        Loading models…
                      </div>
                    )}
                    {status === 'error' && <div className="px-2 py-1.5 text-xs text-muted-foreground">Could not load this provider's models. Type a model ID to use one.</div>}
                    {status === 'unsupported' && !typed && (
                      <div className="px-2 py-1.5 text-xs text-muted-foreground">This provider cannot list its models yet. Type a model ID to use one.</div>
                    )}
                    {models.map(model => {
                      const active = current?.provider_connection_id === connection.id && current.model === model.id
                      const key = `${connection.id}/${model.id}`
                      return (
                        <CommandItem
                          key={key}
                          value={`${model.id} ${model.name} ${connection.name}`}
                          onSelect={() => void select(connection, model.id)}
                          disabled={saving !== null}
                          className="flex items-center gap-2"
                        >
                          {saving === key ? (
                            <Loader2 className="size-3.5 shrink-0 animate-spin" />
                          ) : (
                            <Check className={cn('size-3.5 shrink-0', active ? 'text-violet opacity-100' : 'opacity-0')} />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs">{model.name}</div>
                            {model.name !== model.id && <div className="truncate font-mono text-[0.65rem] text-muted-foreground">{model.id}</div>}
                          </div>
                        </CommandItem>
                      )
                    })}
                    {/* A model the list does not show (or a provider without a list): use the typed ID. */}
                    {typed && !models.some(model => model.id === typed) && status !== 'loading' && (
                      <CommandItem
                        value={`use ${typed} ${connection.name}`}
                        onSelect={() => void select(connection, typed)}
                        disabled={saving !== null}
                        className="flex items-center gap-2"
                      >
                        {saving === `${connection.id}/${typed}` ? (
                          <Loader2 className="size-3.5 shrink-0 animate-spin" />
                        ) : (
                          <PenLine className="size-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="min-w-0 truncate text-xs">
                          Use <span className="font-mono">{typed}</span>
                        </span>
                      </CommandItem>
                    )}
                  </CommandGroup>
                ))}
              </>
            )}
            <CommandSeparator />
            <CommandGroup>
              <CommandItem value="manage models and providers settings" onSelect={manage} className="flex items-center gap-2 text-xs">
                <Settings2 className="size-3.5 shrink-0 text-muted-foreground" />
                Manage models and providers
              </CommandItem>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
