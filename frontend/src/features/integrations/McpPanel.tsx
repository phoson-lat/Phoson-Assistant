import { useEffect, useState, type ClipboardEvent, type FormEvent } from 'react'
import { Loader2, Plug, Plus, RefreshCw } from 'lucide-react'
import { useSearchParams } from 'react-router'

import { StatusBadge } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, completeOAuth, connectMcpServer, disconnectMcpServer, fetchMcpServerIcon, setMcpServerIcon, listMcpServers, refreshMcpServer, setMcpServerEnabled, startMcpSignIn, type McpConnection, type McpServer, type McpTransport } from '@/lib/api'
import { readIcon, rememberServerIcon, rememberServerIcons } from '@/lib/mcp-icons'
import { IntegrationCard } from './IntegrationCard'
import { readReturn, returnAddress } from './oauth'

// A rejected request names its fields; say which and why instead of "Some fields are invalid".
function errorText(error: unknown, fallback: string) {
  if (!(error instanceof ApiError)) return fallback
  const fields = Object.entries(error.fields ?? {})
  return fields.length ? fields.map(([field, message]) => `${FIELD_NAMES[field] ?? field}: ${message}`).join(' · ') : error.message
}

const FIELD_NAMES: Record<string, string> = { name: 'Name', url: 'Server URL', token: 'Token', header: 'Token header', command: 'Command', env: 'Environment variables' }

const TRANSPORTS: { value: McpTransport; label: string }[] = [
  { value: 'http', label: 'HTTP' },
  { value: 'sse', label: 'SSE' },
  { value: 'stdio', label: 'Command (stdio)' },
]

/** KEY=value lines → variables; the line that is not one, or null. */
export function parseEnv(text: string): { env: Record<string, string>; invalid: string | null } {
  // Entries, not assignments: a variable may be called __proto__.
  const entries: [string, string][] = []
  for (const line of text.split(/\r?\n/).filter(item => item.trim())) {
    const at = line.indexOf('=')
    const name = line.slice(0, at).trim()
    if (at < 0 || !name) return { env: Object.fromEntries(entries), invalid: line }
    // The value is taken as written, spaces included.
    entries.push([name, line.slice(at + 1)])
  }
  return { env: Object.fromEntries(entries), invalid: null }
}

const TOOLS_SHOWN = 8

/** The server asked for a sign-in: go there, or paste back the address when it cannot return here. */
function SignIn({ server, onConnected }: {
  server: { name: string; transport: McpTransport; url: string }
  /** With the server the sign-in was for: a pasted address may belong to another one. */
  onConnected: (name: string) => void
}) {
  const [target, setTarget] = useState('')
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const back = returnAddress(window.location)

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (caught) {
      setError(errorText(caught, fallback))
    } finally {
      setBusy(false)
    }
  }

  function finish() {
    const result = readReturn(address)
    if ('error' in result) {
      setError(result.error)
      return
    }
    void run(async () => {
      onConnected((await completeOAuth(result)).provider.replace(/^mcp:/, ''))
    }, 'Could not finish the sign-in.')
  }

  return (
    <div className="grid gap-2 text-xs">
      {!target ? (
        <Button
          type="button"
          size="sm"
          className="justify-self-start"
          disabled={busy}
          onClick={() => run(async () => setTarget((await startMcpSignIn({ ...server, redirect_uri: back.uri })).authorize_url), 'Could not start the sign-in.')}
        >
          {busy && <Loader2 className="animate-spin" />}
          Sign in to {server.name}
        </Button>
      ) : (
        <p>
          <a href={target} {...(back.paste ? { target: '_blank', rel: 'noreferrer' } : {})} className="font-medium underline underline-offset-2">
            Continue to {new URL(target).host}
          </a>
          {back.paste && '. The page you land on will not load: copy its address from the browser and paste it here.'}
        </p>
      )}
      {target && back.paste && (
        <div className="flex flex-wrap gap-2">
          <Input aria-label="Address you were sent to" value={address} onChange={event => setAddress(event.target.value)} placeholder="http://localhost/integrations/oauth/callback?code=…" className="h-8 min-w-0 flex-1 font-mono text-xs md:text-xs" />
          <Button type="button" size="sm" disabled={busy || !address.trim()} onClick={finish}>
            {busy && <Loader2 className="animate-spin" />}
            Finish
          </Button>
        </div>
      )}
      {error && <p className="text-danger" role="alert">{error}</p>}
    </div>
  )
}

const toolCount = (count: number) => `${count} ${count === 1 ? 'tool' : 'tools'}`

/** What a link from the chat can fill in: never a command or a secret. */
type Suggested = { name: string; url: string; transport: McpTransport }

function suggested(params: URLSearchParams): Suggested | null {
  const [name, url, transport] = ['mcp_name', 'mcp_url', 'mcp_transport'].map(key => params.get(key) ?? '')
  return name || url ? { name, url, transport: transport === 'sse' ? 'sse' : 'http' } : null
}

function ConnectForm({ initial, onConnected, onSignedIn, onCancel }: { initial: Suggested | null; onConnected: (server: McpServer) => void; onSignedIn: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(initial?.name ?? '')
  const [url, setUrl] = useState(initial?.url ?? '')
  const [token, setToken] = useState('')
  const [header, setHeader] = useState('Authorization')
  const [transport, setTransport] = useState<McpTransport>(initial?.transport ?? 'http')
  const [command, setCommand] = useState('')
  const [variables, setVariables] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [signIn, setSignIn] = useState<{ name: string; transport: McpTransport; url: string } | null>(null)

  /** A whole "Name: value" line is split at once, so the secret goes to the masked field. */
  function pasteHeader(event: ClipboardEvent<HTMLInputElement>) {
    const [name, ...value] = event.clipboardData.getData('text').split(':')
    // Only a header line: a pasted URL or other text with a colon is left alone.
    if (!value.length || !/^[A-Za-z0-9-]+$/.test(name.trim()) || /^(https?|wss?):\/\//i.test(`${name}:${value.join(':')}`)) return
    event.preventDefault()
    setHeader(name.trim())
    setToken(value.join(':').trim())
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    let connection: McpConnection
    if (transport === 'stdio') {
      const { env, invalid } = parseEnv(variables)
      if (invalid !== null) {
        setError('Write one variable per line, as NAME=value.')
        return
      }
      connection = { name: name.trim(), transport, command: command.trim(), env }
    } else {
      // The header field takes a name; accept a whole "Name: value" line pasted into it.
      const [headerName, ...pasted] = header.split(':')
      connection = { name: name.trim(), transport, url: url.trim(), token: pasted.join(':').trim() || token.trim() || null, header: headerName.trim() || 'Authorization' }
    }
    setBusy(true)
    setError('')
    setSignIn(null)
    try {
      onConnected(await connectMcpServer(connection))
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 428 && connection.transport !== 'stdio') {
        setSignIn({ name: connection.name, transport: connection.transport, url: connection.url })
      } else setError(errorText(caught, 'Could not connect the server.'))
      setBusy(false)
    }
  }

  const field = 'h-8 text-xs md:text-xs'
  return (
    <form onSubmit={submit} className="mt-4 grid gap-3 border-t border-[var(--phoson-hairline)] pt-4" aria-label="Connect an MCP server">
      {initial && <p className="text-xs text-warning">Filled in from a link. Check the address is the service you expect before connecting.</p>}
      <label className="grid gap-1 text-xs">
        <span className="font-medium">Name</span>
        <Input value={name} onChange={event => setName(event.target.value.toLowerCase())} required pattern="[a-z0-9][a-z0-9\-]{0,23}" placeholder="linear" className={field} />
        <span className="text-muted-foreground">Lowercase letters, numbers and dashes. It prefixes the tool names.</span>
      </label>
      <div className="flex flex-wrap items-center gap-2 text-xs" role="group" aria-label="Transport">
        <span className="font-medium">Transport</span>
        {TRANSPORTS.map(item => (
          <Button key={item.value} type="button" size="sm" className="h-7 text-xs" variant={transport === item.value ? 'default' : 'outline'} aria-pressed={transport === item.value} onClick={() => setTransport(item.value)}>
            {item.label}
          </Button>
        ))}
      </div>
      {transport === 'stdio' ? (
        <>
          <label className="grid gap-1 text-xs">
            <span className="font-medium">Command</span>
            <Input value={command} onChange={event => setCommand(event.target.value)} required placeholder="npx -y package-name" className={`${field} font-mono`} />
            <span className="text-muted-foreground">Starts with npx or uvx. It is third-party code: use packages you trust, and put secrets in the variables below.</span>
          </label>
          <label className="grid gap-1 text-xs">
            <span className="font-medium">Environment variables (optional)</span>
            <Textarea value={variables} onChange={event => setVariables(event.target.value)} rows={3} placeholder="API_KEY=value" autoComplete="off" spellCheck={false} className="font-mono text-xs md:text-xs" />
            <span className="text-muted-foreground">One NAME=value per line. Stored encrypted and never shown again.</span>
          </label>
        </>
      ) : (
        <>
          <label className="grid gap-1 text-xs">
            <span className="font-medium">Server URL</span>
            <Input value={url} onChange={event => setUrl(event.target.value)} required type="url" placeholder="https://example.com/mcp" className={`${field} font-mono`} />
          </label>
          <label className="grid gap-1 text-xs">
            <span className="font-medium">Token (optional)</span>
            <Input value={token} onChange={event => setToken(event.target.value)} type="password" autoComplete="off" className={`${field} font-mono`} />
            <span className="text-muted-foreground">Stored encrypted and never shown again.</span>
          </label>
          <details className="text-xs">
            <summary className="cursor-pointer text-muted-foreground">Advanced</summary>
            <label className="mt-2 grid gap-1">
              <span className="font-medium">Token header</span>
              <Input value={header} onChange={event => setHeader(event.target.value)} onPaste={pasteHeader} className={`${field} font-mono`} />
              <span className="text-muted-foreground">In Authorization the token is sent as a Bearer token; in any other header, as written.</span>
            </label>
          </details>
        </>
      )}
      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      )}
      {/* Kept only while the fields still say what the server answered for. */}
      {signIn && signIn.name === name.trim() && signIn.url === url.trim() && signIn.transport === transport && (
        <>
          <p className="text-xs text-muted-foreground">This server asks you to sign in.</p>
          <SignIn server={signIn} onConnected={onSignedIn} />
        </>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <Plug />}
          Connect
        </Button>
      </div>
    </form>
  )
}

function Server({ server, onChange, onRemove, onNotice, onSignedIn }: {
  onSignedIn: (name: string) => void
  server: McpServer
  onChange: (server: McpServer) => void
  onRemove: (id: number) => void
  onNotice: (message: string) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [all, setAll] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  const [choosingIcon, setChoosingIcon] = useState(false)

  function changeIcon(next: McpServer) {
    onChange(next)
    setChoosingIcon(false)
  }

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true)
    try {
      await action()
    } catch (caught) {
      onNotice(errorText(caught, fallback))
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="min-w-0 rounded-md border border-[var(--phoson-hairline)] px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          onClick={() => setChoosingIcon(value => !value)}
          aria-expanded={choosingIcon}
          aria-label={`Change the icon of ${server.name}`}
          title="Change icon"
          className="flex size-6 shrink-0 items-center justify-center rounded-md bg-[var(--phoson-surface-2)]"
        >
          {server.icon ? <img src={server.icon} alt="" className="size-4 rounded-[3px] object-contain" /> : <Plug className="size-3.5 text-muted-foreground" />}
        </button>
        <span className="font-medium">{server.name}</span>
        <span className="text-muted-foreground">{toolCount(server.tools.length)}</span>
        <span className="ml-auto flex items-center gap-1">
          <Switch
            checked={server.enabled}
            disabled={busy}
            aria-label={`Enable ${server.name}`}
            onCheckedChange={enabled => run(async () => onChange(await setMcpServerEnabled(server.id, enabled)), 'Could not update the server.')}
          />
          <Button
            variant="ghost"
            size="sm"
            className="h-7"
            disabled={busy}
            aria-label={`Refresh ${server.name}`}
            onClick={() => run(async () => {
              const next = await refreshMcpServer(server.id)
              onChange(next)
              onNotice(`${next.name} offers ${toolCount(next.tools.length)}.`)
            }, 'Could not refresh the server.')}
          >
            {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          </Button>
          {server.signed_in && (
            <Button variant="ghost" size="sm" className="h-7 text-xs" aria-expanded={signingIn} onClick={() => setSigningIn(value => !value)}>
              Sign in again
            </Button>
          )}
          <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={busy} onClick={() => setConfirming(true)}>
            Disconnect
          </Button>
        </span>
      </div>
      <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground" title={server.transport === 'stdio' ? server.command : server.url}>
        {server.transport === 'stdio' ? server.command : server.url}
      </p>
      {server.tools.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1" aria-label={`Tools of ${server.name}`}>
          {(all ? server.tools : server.tools.slice(0, TOOLS_SHOWN)).map(tool => (
            <li key={tool} className="max-w-full truncate rounded-md bg-[var(--phoson-surface-2)] px-1.5 py-0.5 font-mono text-[0.68rem] text-muted-foreground">
              {tool}
            </li>
          ))}
          {server.tools.length > TOOLS_SHOWN && (
            <li>
              <button type="button" className="rounded-md px-1.5 py-0.5 text-[0.68rem] text-muted-foreground underline-offset-2 hover:underline" onClick={() => setAll(value => !value)} aria-expanded={all}>
                {all ? 'Show fewer' : `+${server.tools.length - TOOLS_SHOWN} more`}
              </button>
            </li>
          )}
        </ul>
      )}
      {choosingIcon && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <label className="cursor-pointer rounded-md border border-[var(--phoson-hairline)] px-2 py-1 font-medium">
            Upload image
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              aria-label={`Icon image for ${server.name}`}
              disabled={busy}
              onChange={event => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void run(async () => changeIcon(await setMcpServerIcon(server.id, await readIcon(file))), 'Could not use that image.')
              }}
            />
          </label>
          {server.transport !== 'stdio' && (
            <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={busy} onClick={() => run(async () => changeIcon(await fetchMcpServerIcon(server.id)), 'Could not get the site’s icon.')}>
              Use the site’s icon
            </Button>
          )}
          {server.icon && (
            <Button variant="ghost" size="sm" className="h-7 text-xs" disabled={busy} onClick={() => run(async () => changeIcon(await setMcpServerIcon(server.id, null)), 'Could not remove the icon.')}>
              Remove icon
            </Button>
          )}
        </div>
      )}
      {signingIn && (
        <div className="mt-2">
          <SignIn server={{ name: server.name, transport: server.transport, url: server.url }} onConnected={name => { setSigningIn(false); onSignedIn(name) }} />
        </div>
      )}
      {confirming && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
          <span className="mr-auto">Agents lose these tools, and its stored secrets are deleted.</span>
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setConfirming(false)}>
            Keep
          </Button>
          <Button
            variant="destructive"
            size="sm"
            className="h-7"
            disabled={busy}
            onClick={() => run(async () => {
              await disconnectMcpServer(server.id)
              onRemove(server.id)
              onNotice(`Disconnected ${server.name}.`)
            }, 'Could not disconnect the server.')}
          >
            Confirm disconnect
          </Button>
        </div>
      )}
    </li>
  )
}

/** MCP servers: any service that publishes one becomes a set of agent tools. */
export function McpPanel({ onNotice, version = 0 }: { onNotice: (message: string) => void; version?: number }) {
  const [servers, setServers] = useState<McpServer[] | null>(null)
  const [params, setParams] = useSearchParams()
  const [initial, setInitial] = useState(() => suggested(params))
  const [adding, setAdding] = useState(initial !== null)
  const [error, setError] = useState('')
  const [reloads, setReloads] = useState(0)

  function signedIn(name: string) {
    setReloads(count => count + 1)
    onNotice(`Connected ${name}.`)
  }

  function close() {
    setAdding(false)
    setInitial(null)
    // Or reloading the page would open the form again.
    if (!suggested(params)) return
    // Only what the link added: the rest of the address, such as the open settings, stays.
    const rest = new URLSearchParams(params)
    for (const key of ['mcp_name', 'mcp_url', 'mcp_transport']) rest.delete(key)
    setParams(rest, { replace: true })
  }

  useEffect(() => {
    const controller = new AbortController()
    listMcpServers(controller.signal)
      // Servers added by signing in are shown on their own cards.
      .then(found => {
        // Aborted means a newer change; the chat shows the same icons, integrations' too.
        if (controller.signal.aborted) return
        rememberServerIcons(found)
        setServers(current => [
          ...found.filter(server => !server.integration),
          // One connected from a link before this answered is not in it.
          ...(current ?? []).filter(server => !found.some(item => item.id === server.id)),
        ])
      })
      .catch(caught => {
        if (!controller.signal.aborted) setError(errorText(caught, 'Could not load MCP servers.'))
      })
    return () => controller.abort()
  }, [version, reloads])

  function replace(next: McpServer) {
    const before = servers?.find(item => item.id === next.id)
    rememberServerIcon(next)
    setServers(current => current?.map(item => (item.id === next.id ? next : item)) ?? [next])
    // A list asked for before this change would bring the old icon back: ask again.
    if (before && before.icon !== next.icon) setReloads(count => count + 1)
  }

  function remove(id: number) {
    const gone = servers?.find(item => item.id === id)
    if (gone) rememberServerIcon({ name: gone.name, icon: null })
    setServers(current => current?.filter(item => item.id !== id) ?? null)
  }

  return (
    <IntegrationCard
      icon={<Plug className="size-[18px]" />}
      title="MCP servers"
      status={servers?.some(server => server.enabled) && <StatusBadge tone="success">Connected</StatusBadge>}
      description="Connect any other MCP server, remote or a command. Its tools ask for approval until you allow them in Tools."
      action={
        servers && !adding && (
          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setAdding(true)}>
            <Plus />
            Add server
          </Button>
        )
      }
    >
      {servers && servers.length > 0 && (
        <ul className="mt-4 grid grid-cols-1 gap-2 border-t border-[var(--phoson-hairline)] pt-4" aria-label="Connected MCP servers">
          {servers.map(server => (
            <Server key={server.id} server={server} onSignedIn={signedIn} onChange={replace} onRemove={remove} onNotice={onNotice} />
          ))}
        </ul>
      )}
      {error && <p className="mt-3 text-xs text-danger">{error}</p>}
      {adding && (
        <ConnectForm
          initial={initial}
          onCancel={close}
          onSignedIn={name => {
            signedIn(name)
            close()
          }}
          onConnected={server => {
            setServers(current => [...(current ?? []), server])
            close()
            onNotice(`Connected ${server.name}: ${toolCount(server.tools.length)}.`)
          }}
        />
      )}
    </IntegrationCard>
  )
}
