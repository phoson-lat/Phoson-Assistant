import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Loader2, Plug } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router'

import { BrandLogo } from '@/components/brand-logo'
import { StatusBadge } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, completeOAuth, disconnectOAuth, listOAuthConnections, startOAuth, type OAuthConnection } from '@/lib/api'
import { IntegrationCard } from './IntegrationCard'
import { CALLBACK_PATH, readReturn, returnAddress, SERVICES } from './oauth'

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback)
const connectedMessage = (name: string, { failed }: OAuthConnection) =>
  failed?.length ? `Connected ${name}, but ${failed.join(', ')} did not answer. Reconnect to try again.` : `Connected ${name}.`
const toolCount = (count: number) => `${count} ${count === 1 ? 'tool' : 'tools'}`

type Service = (typeof SERVICES)[number]

/* The products last asked for, so one that did not answer is still ticked on the next try. */
const productsKey = (id: string) => `phoson.oauth.products.${id}`

function askedFor(id: string): string[] | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(productsKey(id)) ?? 'null')
    return Array.isArray(value) ? value.filter(item => typeof item === 'string') : null
  } catch {
    return null
  }
}

function ServiceCard({ service, connection, onChange, onNotice }: {
  service: Service
  connection?: OAuthConnection
  onChange: (next: OAuthConnection | null) => void
  onNotice: (message: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [clientId, setClientId] = useState('')
  const [secret, setSecret] = useState('')
  // Untouched, it is what was last asked for, so reconnecting does not drop a product.
  const [picked, setChosen] = useState<string[] | null>(null)
  const [pasting, setPasting] = useState('')
  const [address, setAddress] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const back = returnAddress(window.location)
  const connected = connection?.connected === true
  const chosen = picked ?? (connected && connection.servers.length
    ? (askedFor(service.id) ?? connection.servers.map(server => server.name))
    : (service.products?.filter(item => !item.optional).map(item => item.id) ?? []))

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (caught) {
      setError(message(caught, fallback))
    } finally {
      setBusy(false)
    }
  }

  function start() {
    return run(async () => {
      const { authorize_url } = await startOAuth(service.id, {
        redirect_uri: back.uri,
        client_id: clientId.trim(),
        client_secret: secret.trim() || null,
        servers: chosen,
      })
      if (service.products) localStorage.setItem(productsKey(service.id), JSON.stringify(chosen))
      if (back.paste) setPasting(authorize_url)
      else window.location.assign(authorize_url)
    }, `Could not start the ${service.name} sign-in.`)
  }

  function finish(event: FormEvent) {
    event.preventDefault()
    const result = readReturn(address)
    if ('error' in result) {
      setError(result.error)
      return
    }
    return run(async () => {
      const next = await completeOAuth(result)
      onChange(next)
      setOpen(false)
      setPasting('')
      setAddress('')
      setSecret('')
      onNotice(connectedMessage(service.name, next))
    }, `Could not connect ${service.name}.`)
  }

  const needsForm = Boolean(service.setup) || back.paste
  const field = 'h-8 font-mono text-xs md:text-xs'

  return (
    <IntegrationCard
      icon={service.id === 'atlassian'
        ? <span className="flex gap-0.5"><BrandLogo id="jira" size={14} /><BrandLogo id="confluence" size={14} /></span>
        : <BrandLogo id={service.id === 'google' ? 'google-drive' : service.id} size={18} fallback={Plug} />}
      title={service.name}
      status={connected && <StatusBadge tone="success">Connected</StatusBadge>}
      description={service.description}
      action={
        !open && (
          <span className="flex gap-1">
            <Button variant={connected ? 'ghost' : 'outline'} size="sm" className="h-7 text-xs" disabled={busy} onClick={() => (needsForm ? setOpen(true) : start())}>
              {busy && <Loader2 className="animate-spin" />}
              {connected ? 'Reconnect' : 'Connect'}
            </Button>
            {connected && (
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setConfirming(true)}>
                Disconnect
              </Button>
            )}
          </span>
        )
      }
    >
      {connected && connection.servers.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2 text-xs text-muted-foreground" aria-label={`Connected ${service.name} servers`}>
          {connection.servers.map(server => (
            <li key={server.name} className="rounded-md bg-[var(--phoson-surface-2)] px-2 py-0.5">
              {server.name}: {toolCount(server.tools.length)}
            </li>
          ))}
        </ul>
      )}
      {open && (
        <div className="mt-4 grid gap-3 border-t border-[var(--phoson-hairline)] pt-4 text-xs">
          {service.setup && (
            <>
              <ol className="list-decimal space-y-1 pl-4 text-muted-foreground">
                {service.setup.steps.map(step => <li key={step}>{step}</li>)}
              </ol>
              <a href={service.setup.url} target="_blank" rel="noreferrer" className="underline underline-offset-2">Open the {service.name} console</a>
              <p className="min-w-0 break-all">
                Redirect URL: <code className="font-mono">{back.uri}</code>
              </p>
              <label className="grid gap-1">
                <span className="font-medium">Client ID</span>
                <Input value={clientId} onChange={event => setClientId(event.target.value)} placeholder={connection?.client_id || ''} className={field} />
              </label>
              <label className="grid gap-1">
                <span className="font-medium">Client secret{service.setup.secretOptional ? ' (optional with PKCE)' : ''}</span>
                <Input value={secret} onChange={event => setSecret(event.target.value)} type="password" autoComplete="off" className={field} />
                {connection?.client_id && <span className="text-muted-foreground">Leave both empty to use the saved app.</span>}
              </label>
              {service.products && (
                <div className="flex flex-wrap gap-3" role="group" aria-label="Products">
                  {service.products.map(product => (
                    <label key={product.id} className="flex items-center gap-1.5">
                      <input type="checkbox" checked={chosen.includes(product.id)} onChange={event => setChosen(event.target.checked ? [...chosen, product.id] : chosen.filter(id => id !== product.id))} />
                      {product.label}
                    </label>
                  ))}
                </div>
              )}
            </>
          )}
          {pasting && (
            <form onSubmit={finish} className="grid gap-2" aria-label={`Finish connecting ${service.name}`}>
              <p>
                <a href={pasting} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-2">Approve in {service.name}</a>. The page you land on will not load: copy its address from the browser and paste it here.
              </p>
              <Input aria-label="Address you were sent to" value={address} onChange={event => setAddress(event.target.value)} placeholder="http://localhost/integrations/oauth/callback?code=…" className={field} />
              <Button type="submit" size="sm" className="justify-self-end" disabled={busy || !address.trim()}>
                {busy && <Loader2 className="animate-spin" />}
                Finish
              </Button>
            </form>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => { setOpen(false); setPasting(''); setError('') }}>
              Cancel
            </Button>
            {!pasting && (
              <Button size="sm" disabled={busy || (Boolean(service.products) && !chosen.length)} onClick={start}>
                {busy && <Loader2 className="animate-spin" />}
                Continue
              </Button>
            )}
          </div>
        </div>
      )}
      {error && <p className="mt-3 text-xs text-danger" role="alert">{error}</p>}
      {confirming && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="mr-auto">Agents lose these tools. You can also revoke the access in {service.name}.</span>
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setConfirming(false)}>Keep</Button>
          <Button variant="destructive" size="sm" className="h-7" disabled={busy} onClick={() => run(async () => {
            await disconnectOAuth(service.id)
            setConfirming(false)
            onChange(null)
            onNotice(`Disconnected ${service.name}.`)
          }, `Could not disconnect ${service.name}.`)}>
            Confirm disconnect
          </Button>
        </div>
      )}
    </IntegrationCard>
  )
}

/** Services connected by signing in; each adds its hosted MCP tools. */
export function OAuthPanel({ onNotice, onReturn }: { onNotice: (message: string) => void; onReturn?: () => void }) {
  const [connections, setConnections] = useState<OAuthConnection[] | null>(null)
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  // The code works once, and development mode runs effects twice.
  const finished = useRef(false)

  useEffect(() => {
    async function load() {
      if (pathname === CALLBACK_PATH) {
        if (finished.current) return
        finished.current = true
        const result = readReturn(window.location.origin + pathname + search)
        try {
          if ('error' in result) onNotice(result.error)
          else {
            const next = await completeOAuth(result)
            onNotice(connectedMessage(SERVICES.find(item => item.id === next.provider)?.name ?? next.provider.replace(/^mcp:/, ''), next))
            onReturn?.()
          }
        } catch (caught) {
          onNotice(message(caught, 'Could not finish the sign-in.'))
        }
        navigate('/integrations', { replace: true })
        return
      }
      try {
        setConnections(await listOAuthConnections())
      } catch (caught) {
        setConnections([])
        onNotice(message(caught, 'Could not load the integrations.'))
      }
    }
    void load()
  }, [pathname, search, navigate, onNotice, onReturn])

  return (
    <>
      {SERVICES.map(service => (
        <ServiceCard
          key={service.id}
          service={service}
          connection={connections?.find(item => item.provider === service.id)}
          onChange={next => setConnections(current => [...(current ?? []).filter(item => item.provider !== service.id), ...(next ? [next] : [])])}
          onNotice={onNotice}
        />
      ))}
    </>
  )
}
