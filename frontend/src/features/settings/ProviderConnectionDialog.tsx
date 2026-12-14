import { useEffect, useState, type FormEvent } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'

import { ProviderLogo } from '@/components/provider-logo'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  ApiError,
  createProviderConnection,
  updateProviderConnection,
  type ProviderCatalogEntry,
  type ProviderConnection,
  type ProviderConnectionUpdate,
  type ProviderId,
} from '@/lib/api'
import { cn } from '@/lib/utils'
import { ChatGPTDeviceFlow } from './ChatGPTDeviceFlow'
import { Field, invalidProps } from './controls'
import { ENCRYPTION_NOT_CONFIGURED } from './provider-messages'

/** Where people create API keys for each provider (from Phoson-Desktop's providers.ts). */
const KEYS_URL: Partial<Record<ProviderId, string>> = {
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
  openrouter: 'https://openrouter.ai/keys',
}

const OLLAMA_PLACEHOLDER = 'http://localhost:11434'

type Errors = Partial<Record<'name' | 'api_key' | 'base_url' | 'form', string>>

/** Turns a failed save into messages next to the right field. */
function saveErrors(error: unknown): Errors {
  if (!(error instanceof ApiError)) return { form: 'Could not save the provider. Try again.' }
  if (error.status === 503) return { form: ENCRYPTION_NOT_CONFIGURED }
  if (Object.keys(error.fields).length > 0) {
    const { name, api_key, base_url } = error.fields
    return {
      name,
      api_key,
      base_url,
      form: name || api_key || base_url ? undefined : error.message,
    }
  }
  // The server reports URL problems as a plain 422 detail.
  if (error.status === 422 && /url/i.test(error.message)) {
    return {
      base_url: /allowlist/i.test(error.message)
        ? 'This address is not allowed. The server administrator must add it to PHOSON_OLLAMA_ALLOWLIST exactly as written.'
        : error.message,
    }
  }
  return { form: error.message }
}

/**
 * Adds a provider connection, or edits one when `connection` is set. The stored key
 * is never shown: editing leaves the key field empty and only a new value replaces it.
 */
export function ProviderConnectionDialog({
  open,
  catalog,
  connection,
  onClose,
  onSaved,
  onDeviceConnected,
}: {
  open: boolean
  catalog: ProviderCatalogEntry[]
  connection: ProviderConnection | null
  onClose: () => void
  onSaved: (saved: ProviderConnection, created: boolean) => void
  /** A ChatGPT sign-in finished; the section reloads to pick up the new connection. */
  onDeviceConnected: (connectionId: number) => void
}) {
  const editing = connection !== null
  const [provider, setProvider] = useState<ProviderId>('openai')
  const [name, setName] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [errors, setErrors] = useState<Errors>({})
  const [saving, setSaving] = useState(false)

  // Start from the connection being edited, or from the first provider.
  useEffect(() => {
    if (!open) return
    const first = catalog[0]?.id ?? 'openai'
    setProvider(connection?.provider ?? first)
    setName(connection?.name ?? catalog.find(item => item.id === first)?.name ?? '')
    setApiKey('')
    setBaseUrl(connection?.provider === 'ollama' ? connection.base_url : '')
    setErrors({})
  }, [open, connection, catalog])

  const entry = catalog.find(item => item.id === provider)
  const needsKey = Boolean(entry?.requires_api_key)
  const needsUrl = Boolean(entry?.requires_base_url)
  // ChatGPT signs in with a device code instead of an API key, and its credential cannot be edited here.
  const chatgpt = provider === 'chatgpt'
  const deviceFlow = chatgpt && !editing

  function pickProvider(id: ProviderId) {
    // Keep a custom name; replace the default one.
    if (!name.trim() || catalog.some(item => item.name === name)) setName(catalog.find(item => item.id === id)?.name ?? '')
    setProvider(id)
    setErrors({})
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    const found: Errors = {}
    if (!name.trim()) found.name = 'Enter a name.'
    // A new connection needs its key; an edited one keeps the saved key when left empty.
    if (needsKey && !apiKey.trim() && !(editing && connection.has_api_key)) found.api_key = 'Enter the API key.'
    if (needsUrl && !baseUrl.trim()) found.base_url = 'Enter the Ollama address.'
    setErrors(found)
    if (Object.keys(found).length > 0) return

    setSaving(true)
    try {
      let saved: ProviderConnection
      if (editing) {
        const patch: ProviderConnectionUpdate = {}
        if (name.trim() !== connection.name) patch.name = name.trim()
        if (apiKey.trim() && !chatgpt) patch.api_key = apiKey.trim()
        if (needsUrl && baseUrl.trim() !== connection.base_url) patch.base_url = baseUrl.trim()
        saved = Object.keys(patch).length > 0 ? await updateProviderConnection(connection.id, patch) : connection
      } else {
        saved = await createProviderConnection({
          name: name.trim(),
          provider,
          ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
          ...(needsUrl ? { base_url: baseUrl.trim() } : {}),
        })
      }
      setApiKey('')
      onSaved(saved, !editing)
    } catch (error) {
      setErrors(saveErrors(error))
    } finally {
      setSaving(false)
    }
  }

  const keysUrl = KEYS_URL[provider]

  return (
    <Dialog open={open} onOpenChange={value => !value && !saving && onClose()}>
      <DialogContent className="max-w-md gap-0 p-0 sm:max-w-md">
        <form noValidate onSubmit={submit}>
          <DialogHeader className="px-5 py-4 text-left">
            <DialogTitle className="text-base">{editing ? `Edit ${connection.name}` : 'Add a provider'}</DialogTitle>
            <DialogDescription className="text-xs">
              {editing
                ? chatgpt
                  ? 'Rename this ChatGPT connection.'
                  : 'Leave the API key empty to keep the saved one.'
                : 'Connect a model provider account. Credentials are encrypted on the server and never shown again.'}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 px-5 pb-5">
            {!editing && (
              <div role="radiogroup" aria-label="Provider" className="grid grid-cols-2 gap-2">
                {catalog.map(item => {
                  const active = item.id === provider
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => pickProvider(item.id)}
                      className={cn(
                        'flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left text-xs transition-colors',
                        active
                          ? 'border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)] text-foreground'
                          : 'border-[var(--phoson-hairline)] text-muted-foreground dashboard-hover hover:text-foreground',
                      )}
                    >
                      <ProviderLogo id={item.id} size={16} className={active ? 'text-violet' : undefined} />
                      {item.name}
                    </button>
                  )
                })}
              </div>
            )}

            {deviceFlow ? (
              <ChatGPTDeviceFlow key={String(open)} onConnected={onDeviceConnected} />
            ) : (
              <>
                <Field label="Name" htmlFor="provider-name" hint="Helps you tell accounts apart." error={errors.name}>
                  <Input
                    {...invalidProps('provider-name', errors.name)}
                    value={name}
                    maxLength={100}
                    onChange={event => setName(event.target.value)}
                    className="h-9 text-xs md:text-xs"
                  />
                </Field>

                {needsUrl && (
                  <Field label="Ollama address" htmlFor="provider-url" hint="Must match an address the server administrator allowed, exactly as written." error={errors.base_url}>
                    <Input
                      {...invalidProps('provider-url', errors.base_url)}
                      type="url"
                      inputMode="url"
                      value={baseUrl}
                      maxLength={500}
                      placeholder={OLLAMA_PLACEHOLDER}
                      onChange={event => setBaseUrl(event.target.value)}
                      className="h-9 font-mono text-xs md:text-xs"
                    />
                  </Field>
                )}

                {chatgpt ? (
                  <p className="text-xs text-muted-foreground">Signed in with ChatGPT. To sign in again, delete this connection and connect ChatGPT again.</p>
                ) : (
                  <Field
                    label={needsKey ? 'API key' : 'API key (optional)'}
                    htmlFor="provider-key"
                    hint={
                      editing && connection.has_api_key ? (
                        'A key is saved. Enter a new one only to replace it.'
                      ) : keysUrl ? (
                        <a href={keysUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-violet-soft underline-offset-2 hover:underline">
                          Get an API key
                          <ExternalLink className="size-3" />
                        </a>
                      ) : (
                        'Only needed if your Ollama server requires one.'
                      )
                    }
                    error={errors.api_key}
                  >
                    {/* Never prefilled: the server does not return saved keys. */}
                    <Input
                      {...invalidProps('provider-key', errors.api_key)}
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={apiKey}
                      maxLength={500}
                      placeholder={editing && connection.has_api_key ? 'Saved key (hidden)' : undefined}
                      onChange={event => setApiKey(event.target.value)}
                      className="h-9 font-mono text-xs md:text-xs"
                    />
                  </Field>
                )}
              </>
            )}

            {errors.form && (
              <p role="alert" className="rounded-[var(--radius)] border border-danger/35 p-3 text-xs text-danger">
                {errors.form}
              </p>
            )}
          </div>

          <DialogFooter className="border-t border-[var(--dashboard-border)] px-5 py-3">
            <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onClose}>
              Cancel
            </Button>
            {!deviceFlow && (
              <Button type="submit" size="sm" disabled={saving}>
                {saving && <Loader2 className="animate-spin" />}
                {saving ? 'Saving…' : editing ? 'Save changes' : 'Add provider'}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
