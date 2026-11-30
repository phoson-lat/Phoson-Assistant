import { useEffect, useState } from 'react'
import { Check, CircleAlert, Copy, ExternalLink, Loader2, RotateCw, TimerOff } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, pollChatGPTDevice, startChatGPTDevice, type ChatGPTDeviceStart } from '@/lib/api'
import { Field } from './controls'
import { ENCRYPTION_NOT_CONFIGURED } from './provider-messages'

/*
 * Connects a ChatGPT account with a device code: the server starts the sign-in,
 * the person authorizes it at OpenAI, and the browser polls until it completes.
 * No ChatGPT password or token ever passes through this page.
 */

type Flow =
  | { phase: 'idle' }
  | { phase: 'starting' }
  | { phase: 'waiting'; start: ChatGPTDeviceStart; expiresAt: number }
  | { phase: 'complete' }
  | { phase: 'expired' }
  | { phase: 'error'; message: string }

/** Extra wait after a 429, like OAuth's slow_down. */
const SLOW_DOWN_MS = 5000
/** Consecutive network or server failures tolerated while polling. */
const MAX_POLL_FAILURES = 3

function startError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 503 && /encryption/i.test(error.message)) return ENCRYPTION_NOT_CONFIGURED
    if (error.status === 503) return 'ChatGPT sign-in is not available on this server.'
    if (error.status === 502) return 'Could not reach OpenAI to start the sign-in. Try again in a moment.'
    return error.message
  }
  return 'Could not start the ChatGPT sign-in.'
}

function useCountdown(until: number | null) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (until === null) return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [until])
  if (until === null) return null
  // Round down so the countdown never shows more time than the server granted.
  const seconds = Math.max(0, Math.floor((until - now) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function ChatGPTDeviceFlow({ onConnected }: { onConnected: (connectionId: number) => void }) {
  const [name, setName] = useState('ChatGPT')
  const [flow, setFlow] = useState<Flow>({ phase: 'idle' })
  const [copied, setCopied] = useState(false)
  const remaining = useCountdown(flow.phase === 'waiting' ? flow.expiresAt : null)

  async function start() {
    setFlow({ phase: 'starting' })
    try {
      const started = await startChatGPTDevice(name.trim() || undefined)
      setFlow({ phase: 'waiting', start: started, expiresAt: Date.now() + started.expires_in * 1000 })
    } catch (error) {
      setFlow({ phase: 'error', message: startError(error) })
    }
  }

  // Poll no faster than the server's interval; stop on completion, expiry, error or unmount.
  const waiting = flow.phase === 'waiting' ? flow : null
  useEffect(() => {
    if (!waiting) return
    const { start: started, expiresAt } = waiting
    let cancelled = false
    let timer: number | undefined
    let delay = Math.max(1, started.interval) * 1000
    let failures = 0

    const tick = async () => {
      if (cancelled) return
      if (Date.now() >= expiresAt) return setFlow({ phase: 'expired' })
      try {
        const result = await pollChatGPTDevice(started.authorization_id)
        if (cancelled) return
        failures = 0
        if (result.status === 'complete') {
          setFlow({ phase: 'complete' })
          onConnected(result.provider_connection_id)
          return
        }
        if (result.status === 'expired') return setFlow({ phase: 'expired' })
      } catch (error) {
        if (cancelled) return
        if (error instanceof ApiError && error.status === 429) {
          delay += SLOW_DOWN_MS
        } else if (error instanceof ApiError && error.status === 404) {
          return setFlow({ phase: 'error', message: 'This sign-in is no longer available. Start again.' })
        } else if (++failures >= MAX_POLL_FAILURES) {
          return setFlow({ phase: 'error', message: 'Lost contact while waiting for the authorization. Start again to get a new code.' })
        }
      }
      timer = window.setTimeout(tick, delay)
    }

    timer = window.setTimeout(tick, delay)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
    // onConnected is called once at the end; the flow object identity drives polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waiting])

  async function copy(code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard can be blocked; the code is still visible to copy by hand.
    }
  }

  if (flow.phase === 'idle' || flow.phase === 'starting') {
    return (
      <div className="space-y-4">
        <p className="text-xs text-muted-foreground">
          Sign in with your ChatGPT account instead of an API key. You will get a code to enter on OpenAI's site; Phoson never sees your ChatGPT password.
        </p>
        <Field label="Name" htmlFor="chatgpt-name" hint="Helps you tell accounts apart.">
          <Input id="chatgpt-name" value={name} maxLength={100} onChange={event => setName(event.target.value)} className="h-9 text-xs md:text-xs" />
        </Field>
        <Button type="button" className="w-full" disabled={flow.phase === 'starting'} onClick={() => void start()}>
          {flow.phase === 'starting' && <Loader2 className="animate-spin" />}
          {flow.phase === 'starting' ? 'Getting a code…' : 'Get a sign-in code'}
        </Button>
      </div>
    )
  }

  if (flow.phase === 'waiting') {
    const { user_code: code, verification_uri: uri } = flow.start
    return (
      <div className="space-y-4">
        <ol className="list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
          <li>Open the OpenAI sign-in page and log in to ChatGPT.</li>
          <li>Enter the code below and authorize the device.</li>
          <li>Come back here; this connects automatically.</li>
        </ol>
        <div className="flex items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] px-4 py-3">
          <span className="font-mono text-xl font-semibold tracking-[0.2em]" aria-label={`Code ${code.split('').join(' ')}`}>
            {code}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={() => void copy(code)} aria-label="Copy code">
            {copied ? <Check className="text-success" /> : <Copy />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
        <Button asChild className="w-full">
          <a href={uri} target="_blank" rel="noopener noreferrer">
            Open OpenAI sign-in
            <ExternalLink />
          </a>
        </Button>
        <p role="status" className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          Waiting for authorization… code expires in {remaining}
        </p>
      </div>
    )
  }

  if (flow.phase === 'complete') {
    return (
      <p role="status" className="flex items-center justify-center gap-2 py-4 text-sm text-success">
        <Check className="size-4" />
        ChatGPT connected.
      </p>
    )
  }

  const expired = flow.phase === 'expired'
  return (
    <div className="space-y-4">
      <div role="alert" className="flex gap-2.5 rounded-[var(--radius)] border border-danger/35 p-3 text-xs">
        {expired ? <TimerOff className="mt-0.5 size-3.5 shrink-0 text-danger" /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-danger" />}
        <p>{expired ? 'The code expired before it was authorized.' : flow.message}</p>
      </div>
      <Button type="button" variant="outline" className="w-full" onClick={() => void start()}>
        <RotateCw />
        Get a new code
      </Button>
    </div>
  )
}
