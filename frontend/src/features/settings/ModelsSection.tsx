import { useCallback, useEffect, useMemo, useState } from 'react'
import { Check, CircleAlert, Loader2, Pencil, Plus, RotateCw, Search, Trash2, Zap } from 'lucide-react'

import { StatusBadge } from '@/components/page'
import { ProviderLogo } from '@/components/provider-logo'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  ApiError,
  deleteProviderConnection,
  getAgentModel,
  getProviderCatalog,
  listProviderConnections,
  listProviderModels,
  setAgentModel,
  testProviderConnection,
  type AgentModel,
  type ProviderCatalogEntry,
  type ProviderConnection,
  type ProviderModel,
} from '@/lib/api'
import { cn } from '@/lib/utils'
import { Field, SectionTitle, SettingsCard, SettingsGroups, SimpleSelect, useSave } from './controls'
import { ProviderConnectionDialog } from './ProviderConnectionDialog'

/*
 * Settings → Models: provider accounts and the model the agent uses.
 * "Saved" and "tested" are different states: a connection is only known to work
 * after a test in this session, and even then the provider may not offer every model.
 */

type TestState = { status: 'testing' } | { status: 'ok' } | { status: 'failed'; message: string }

const errorText = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback)

function testFailure(error: unknown, provider: string) {
  if (error instanceof ApiError) {
    if (error.status === 502)
      return provider === 'ollama'
        ? 'Could not reach this Ollama server. Check that it is running and reachable from the Phoson server.'
        : 'The provider rejected the request or could not be reached. Check the key and try again.'
    if (error.status === 503) return 'The server cannot read the saved key. Ask the administrator to check PHOSON_CREDENTIAL_KEY.'
    return error.message
  }
  return 'Could not test the connection.'
}

/* ── Agent model ────────────────────────────────────────────────────────── */

type ModelList = { status: 'idle' } | { status: 'loading' } | { status: 'unsupported' } | { status: 'error'; message: string } | { status: 'ready'; models: ProviderModel[] }

function ModelPicker({ list, value, onChange, onRetry }: { list: ModelList; value: string; onChange: (model: string) => void; onRetry: () => void }) {
  const [query, setQuery] = useState('')
  const [manual, setManual] = useState(false)
  const models = list.status === 'ready' ? list.models : []
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? models.filter(model => `${model.id} ${model.name}`.toLowerCase().includes(q)) : models
  }, [models, query])

  // Without a usable list, typing the ID is the only way forward.
  const listUnavailable = list.status === 'error' || list.status === 'unsupported' || (list.status === 'ready' && models.length === 0)
  const showManual = manual || listUnavailable

  return (
    <div className="space-y-2">
      {list.status === 'loading' && (
        <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          Loading models from the provider…
        </p>
      )}
      {list.status === 'error' && (
        <div role="alert" className="flex items-start justify-between gap-3 rounded-[var(--radius)] border border-danger/35 p-3 text-xs">
          <span className="flex gap-2">
            <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-danger" />
            <span>Could not load models: {list.message} The connection is still saved; you can retry or enter a model ID below.</span>
          </span>
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            <RotateCw />
            Retry
          </Button>
        </div>
      )}
      {list.status === 'unsupported' && (
        <p className="text-xs text-muted-foreground">This provider cannot list its models here yet. Enter a model your plan supports, exactly as the provider names it.</p>
      )}
      {list.status === 'ready' && models.length === 0 && (
        <p className="text-xs text-muted-foreground">This account has no models available. Enter a model ID below if you know one.</p>
      )}

      {list.status === 'ready' && models.length > 0 && (
        <>
          <label className="relative block">
            <span className="sr-only">Search models</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={event => setQuery(event.target.value)} placeholder={`Search ${models.length} models…`} className="h-8 pl-8 text-xs md:text-xs" />
          </label>
          <div role="radiogroup" aria-label="Model" className="max-h-52 overflow-y-auto rounded-[var(--radius)] border border-[var(--phoson-hairline)] p-1">
            {filtered.length === 0 && <p className="px-2 py-3 text-center text-xs text-muted-foreground">No models match “{query}”.</p>}
            {filtered.map(model => {
              const active = model.id === value
              return (
                <button
                  key={model.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => {
                    onChange(model.id)
                    setManual(false)
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs',
                    active ? 'bg-[var(--dashboard-active)] text-foreground' : 'dashboard-hover',
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{model.name}</span>
                    {model.name !== model.id && <span className="block truncate font-mono text-[0.65rem] text-muted-foreground">{model.id}</span>}
                  </span>
                  {active && <Check className="size-3.5 shrink-0 text-violet" />}
                </button>
              )
            })}
          </div>
        </>
      )}

      {showManual ? (
        <Field
          label="Model ID"
          htmlFor="agent-model-id"
          hint={list.status === 'unsupported' ? 'Required: there is no list to pick from yet.' : 'Exactly as the provider names it, for example gpt-4.1-mini.'}
        >
          <Input
            id="agent-model-id"
            value={value}
            maxLength={200}
            spellCheck={false}
            onChange={event => onChange(event.target.value)}
            className="h-9 font-mono text-xs md:text-xs"
          />
        </Field>
      ) : (
        list.status === 'ready' && (
          <button type="button" className="text-[0.68rem] text-violet-soft underline-offset-2 hover:underline" onClick={() => setManual(true)}>
            Can't find it? Enter a model ID
          </button>
        )
      )}
    </div>
  )
}

function AgentModelCard({
  connections,
  agent,
  suggested,
  onSaved,
}: {
  connections: ProviderConnection[]
  agent: AgentModel | null
  /** A connection just added; offered here so its model can be chosen next. */
  suggested: number | null
  onSaved: (agent: AgentModel) => void
}) {
  const [connectionId, setConnectionId] = useState<number | null>(agent?.provider_connection_id ?? connections[0]?.id ?? null)
  const [model, setModel] = useState(agent?.model ?? '')
  const [list, setList] = useState<ModelList>({ status: 'idle' })
  const [reloadKey, setReloadKey] = useState(0)
  const save = useSave()

  // Follow the saved selection, and fall back when the chosen connection disappears.
  useEffect(() => {
    setConnectionId(current => (current !== null && connections.some(item => item.id === current) ? current : (agent?.provider_connection_id ?? connections[0]?.id ?? null)))
  }, [connections, agent])
  useEffect(() => {
    if (agent) setModel(agent.model)
  }, [agent])
  useEffect(() => {
    if (suggested === null || !connections.some(item => item.id === suggested)) return
    setConnectionId(suggested)
    setModel(suggested === agent?.provider_connection_id ? agent.model : '')
    // Only when a new suggestion arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suggested])

  const provider = connections.find(item => item.id === connectionId)?.provider

  // The provider's catalog is fetched live each time; it can fail independently of the saved connection.
  useEffect(() => {
    if (connectionId === null) return setList({ status: 'idle' })
    // ChatGPT sign-ins cannot list models yet (the server answers 501).
    if (provider === 'chatgpt') return setList({ status: 'unsupported' })
    const abort = new AbortController()
    setList({ status: 'loading' })
    listProviderModels(connectionId, abort.signal)
      .then(models => setList({ status: 'ready', models }))
      .catch(error => {
        if (abort.signal.aborted) return
        if (error instanceof ApiError && error.status === 501) return setList({ status: 'unsupported' })
        setList({
          status: 'error',
          message: error instanceof ApiError && error.status === 502 ? 'the provider did not answer.' : errorText(error, 'unknown error.'),
        })
      })
    return () => abort.abort()
  }, [connectionId, provider, reloadKey])

  if (connections.length === 0) {
    return (
      <SettingsCard title="Agent model" hint="The model your agent uses to plan and answer.">
        <p className="text-xs text-muted-foreground">Add a provider below, then choose one of its models here.</p>
      </SettingsCard>
    )
  }

  const dirty = connectionId !== null && model.trim() !== '' && (connectionId !== agent?.provider_connection_id || model.trim() !== agent?.model)
  const listed = list.status === 'ready' && list.models.some(item => item.id === model.trim())

  function changeConnection(value: string) {
    const next = Number(value)
    setConnectionId(next)
    // A model ID rarely carries over between providers.
    setModel(next === agent?.provider_connection_id ? agent.model : '')
  }

  function submit() {
    if (connectionId === null || !model.trim()) return
    void save.run(async () => onSaved(await setAgentModel(connectionId, model.trim()))).catch(() => {})
  }

  return (
    <SettingsCard
      title="Agent model"
      hint="The model your agent uses to plan and answer."
      onSubmit={submit}
      dirty={dirty}
      status={save.status}
      error={save.error}
      footerNote={agent ? `In use: ${agent.model} via ${agent.provider_connection_name}` : 'No model chosen yet.'}
    >
      <Field label="Provider account" htmlFor="agent-connection">
        <SimpleSelect
          id="agent-connection"
          label="Provider account"
          value={connectionId === null ? '' : String(connectionId)}
          onChange={changeConnection}
          options={connections.map(item => ({
            value: String(item.id),
            label: item.name,
          }))}
        />
      </Field>
      <ModelPicker list={list} value={model} onChange={setModel} onRetry={() => setReloadKey(key => key + 1)} />
      {model.trim() && list.status === 'ready' && list.models.length > 0 && !listed && (
        <p className="flex items-center gap-1.5 text-[0.68rem] text-warning">
          <CircleAlert className="size-3.5" />
          This model is not in the provider's current list for this account.
        </p>
      )}
    </SettingsCard>
  )
}

/* ── Provider connections ───────────────────────────────────────────────── */

function ConnectionRow({
  connection,
  catalogName,
  inUse,
  test,
  onTest,
  onEdit,
  onDelete,
}: {
  connection: ProviderConnection
  catalogName: string
  inUse: boolean
  test?: TestState
  onTest: () => void
  onEdit: () => void
  onDelete: () => Promise<void>
}) {
  const chatgpt = connection.provider === 'chatgpt'
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  async function remove() {
    setDeleting(true)
    setError('')
    try {
      await onDelete()
    } catch (cause) {
      setError(errorText(cause, 'Could not delete the provider.'))
      setDeleting(false)
    }
  }

  return (
    <li className="py-3">
      <div className="flex items-start gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)]">
          <ProviderLogo id={connection.provider} size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="truncate text-xs font-medium">{connection.name}</p>
            {inUse && <StatusBadge tone="violet">Used by the agent</StatusBadge>}
          </div>
          <p className="truncate text-[0.68rem] text-muted-foreground">
            {catalogName}
            {connection.provider === 'ollama' && ` · ${connection.base_url}`} ·{' '}
            {chatgpt ? (connection.has_api_key ? 'Signed in with ChatGPT' : 'Not signed in') : connection.has_api_key ? 'Key saved' : 'No key'}
          </p>
          <div className="mt-1.5" aria-live="polite">
            {chatgpt && <StatusBadge tone="muted">Connected · testing not available yet</StatusBadge>}
            {!chatgpt && !test && <StatusBadge tone="muted">Saved · not tested</StatusBadge>}
            {test?.status === 'testing' && (
              <span className="inline-flex items-center gap-1.5 text-[0.68rem] text-muted-foreground">
                <Loader2 className="size-3 animate-spin" />
                Testing…
              </span>
            )}
            {test?.status === 'ok' && <StatusBadge tone="success">Connection works</StatusBadge>}
            {test?.status === 'failed' && (
              <span className="flex items-start gap-1.5 text-[0.68rem] text-danger">
                <CircleAlert className="mt-px size-3 shrink-0" />
                {test.message}
              </span>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {/* ChatGPT connections cannot be tested yet (the server answers 501). */}
          {!chatgpt && (
            <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={onTest} disabled={test?.status === 'testing'}>
              <Zap />
              Test
            </Button>
          )}
          <Button type="button" variant="ghost" size="icon" className="size-7" aria-label={`Edit ${connection.name}`} onClick={onEdit}>
            <Pencil className="size-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 text-muted-foreground hover:text-danger"
            aria-label={`Delete ${connection.name}`}
            onClick={() => setConfirming(true)}
          >
            <Trash2 className="size-3.5" />
          </Button>
        </div>
      </div>
      {confirming && (
        <div
          role="alertdialog"
          aria-label={`Delete ${connection.name}?`}
          className="mt-2 flex flex-col gap-2 rounded-[var(--radius)] border border-danger/35 p-3 text-xs sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            Delete <span className="font-medium">{connection.name}</span>?{inUse && ' The agent will have no model until you choose another.'}
            {error && <span className="block text-danger">{error}</span>}
          </p>
          <div className="flex shrink-0 justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={deleting} onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="border-danger/40 text-danger hover:bg-danger/10 hover:text-danger"
              disabled={deleting}
              onClick={() => void remove()}
            >
              {deleting && <Loader2 className="animate-spin" />}
              Delete
            </Button>
          </div>
        </div>
      )}
    </li>
  )
}

/* ── Section ────────────────────────────────────────────────────────────── */

type Loaded = {
  catalog: ProviderCatalogEntry[]
  connections: ProviderConnection[]
  agent: AgentModel | null
}

export function ModelsSection() {
  const [data, setData] = useState<Loaded | null>(null)
  const [loadError, setLoadError] = useState('')
  const [tests, setTests] = useState<Record<number, TestState>>({})
  const [editing, setEditing] = useState<ProviderConnection | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [suggested, setSuggested] = useState<number | null>(null)

  const load = useCallback(() => {
    setLoadError('')
    Promise.all([getProviderCatalog(), listProviderConnections(), getAgentModel()])
      .then(([catalog, connections, agent]) => setData({ catalog, connections, agent }))
      .catch(error => setLoadError(errorText(error, 'Could not load your providers.')))
  }, [])

  useEffect(load, [load])

  if (!data) {
    return (
      <div className="space-y-5">
        <SectionTitle title="Models" hint="Provider accounts and the model your agent uses." />
        {loadError ? (
          <div role="alert" className="flex items-center justify-between gap-3 text-xs">
            <span className="text-danger">{loadError}</span>
            <Button type="button" variant="outline" size="sm" onClick={load}>
              <RotateCw />
              Try again
            </Button>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            Loading providers…
          </p>
        )}
      </div>
    )
  }

  const { catalog, connections, agent } = data
  const catalogName = (id: string) => catalog.find(item => item.id === id)?.name ?? id

  async function test(connection: ProviderConnection) {
    setTests(map => ({ ...map, [connection.id]: { status: 'testing' } }))
    try {
      await testProviderConnection(connection.id)
      setTests(map => ({ ...map, [connection.id]: { status: 'ok' } }))
    } catch (error) {
      setTests(map => ({
        ...map,
        [connection.id]: {
          status: 'failed',
          message: testFailure(error, connection.provider),
        },
      }))
    }
  }

  async function remove(connection: ProviderConnection) {
    await deleteProviderConnection(connection.id)
    setData(
      current =>
        current && {
          ...current,
          connections: current.connections.filter(item => item.id !== connection.id),
          // The server clears the agent's model together with its connection.
          agent: current.agent?.provider_connection_id === connection.id ? null : current.agent,
        },
    )
  }

  async function deviceConnected(connectionId: number) {
    // The new connection exists only on the server; fetch the list to show it.
    try {
      const connections = await listProviderConnections()
      setData(current => current && { ...current, connections })
      setSuggested(connectionId)
    } catch {
      load()
    }
    // Leave a moment for the "connected" confirmation.
    window.setTimeout(() => setDialogOpen(false), 900)
  }

  function saved(connection: ProviderConnection, created: boolean) {
    setDialogOpen(false)
    if (created) setSuggested(connection.id)
    setData(
      current =>
        current && {
          ...current,
          connections: created ? [...current.connections, connection] : current.connections.map(item => (item.id === connection.id ? connection : item)),
          agent: current.agent?.provider_connection_id === connection.id ? { ...current.agent, provider_connection_name: connection.name } : current.agent,
        },
    )
    // New or changed credentials have not been tested yet.
    setTests(map => {
      const next = { ...map }
      delete next[connection.id]
      return next
    })
  }

  return (
    <SettingsGroups>
      <AgentModelCard connections={connections} agent={agent} suggested={suggested} onSaved={value => setData(current => current && { ...current, agent: value })} />

      <section className="py-5 first:pt-0 last:pb-0" aria-labelledby="providers-title">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="providers-title" className="text-sm font-medium">
              Providers
            </h2>
            <p className="mt-0.5 text-[0.7rem] text-muted-foreground">
              Credentials are encrypted on the server and never shown again. Requests to providers leave your infrastructure.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setEditing(null)
              setDialogOpen(true)
            }}
          >
            <Plus />
            Add provider
          </Button>
        </div>
        {connections.length === 0 ? (
          <p className="mt-4 rounded-[var(--radius)] border border-dashed border-[var(--phoson-hairline)] p-4 text-center text-xs text-muted-foreground">
            No providers yet. Add OpenAI, Anthropic, OpenRouter, your ChatGPT account or a local Ollama server.
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-[var(--phoson-hairline)]">
            {connections.map(connection => (
              <ConnectionRow
                key={connection.id}
                connection={connection}
                catalogName={catalogName(connection.provider)}
                inUse={agent?.provider_connection_id === connection.id}
                test={tests[connection.id]}
                onTest={() => void test(connection)}
                onEdit={() => {
                  setEditing(connection)
                  setDialogOpen(true)
                }}
                onDelete={() => remove(connection)}
              />
            ))}
          </ul>
        )}
      </section>

      <ProviderConnectionDialog
        open={dialogOpen}
        catalog={catalog}
        connection={editing}
        onClose={() => setDialogOpen(false)}
        onSaved={saved}
        onDeviceConnected={connectionId => void deviceConnected(connectionId)}
      />
    </SettingsGroups>
  )
}
