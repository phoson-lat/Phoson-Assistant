import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { AlertTriangle, ExternalLink, Loader2 } from 'lucide-react'
import { Link } from 'react-router'

import { ChannelIcon } from '@/components/channel-icon'
import { IconTile, Panel, StatusBadge } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  ApiError,
  connectTelegramBot,
  disconnectTelegram,
  getTelegram,
  startTelegramLink,
  unlinkTelegramChat,
  type TelegramLink,
  type TelegramStatus,
} from '@/lib/api'
import { relativeTime } from '@/lib/conversations'

/*
 * Telegram: the user's own bot from BotFather, linked to their private chat with a
 * one-time link. While a link is open the panel checks every few seconds, so it shows
 * the chat as soon as the user presses Start in Telegram.
 */

const LINK_POLL_MS = 3000

const errorText = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback)

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2 text-[0.8125rem]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right">{children}</dd>
    </div>
  )
}

function ConnectBot({ onConnected }: { onConnected: (status: TelegramStatus) => void }) {
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      onConnected(await connectTelegramBot(token.trim()))
      setToken('')
    } catch (caught) {
      setError(errorText(caught, 'Could not connect the bot.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} aria-label="Connect a Telegram bot" className="mt-4 grid gap-3 border-t border-[var(--phoson-hairline)] pt-4">
      <ol className="list-decimal space-y-1 pl-4 text-xs text-muted-foreground">
        <li>
          In Telegram, open{' '}
          <a href="https://t.me/BotFather" target="_blank" rel="noreferrer" className="text-foreground underline underline-offset-2">
            @BotFather
          </a>{' '}
          and send <code className="font-mono">/newbot</code>.
        </li>
        <li>Choose a name and a username for your bot.</li>
        <li>Paste the token BotFather gives you here. It is stored encrypted.</li>
      </ol>
      <div className="grid gap-1.5">
        <Label htmlFor="telegram-token" className="text-xs">
          Bot token
        </Label>
        <Input
          id="telegram-token"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={token}
          onChange={event => setToken(event.target.value)}
          placeholder="123456789:AA…"
          required
          className="h-8 font-mono text-xs md:text-xs"
        />
      </div>
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={busy || !token.trim()}>
          {busy && <Loader2 className="animate-spin" />}
          Connect bot
        </Button>
      </div>
    </form>
  )
}

function LinkChat({ link, onStart, busy }: { link: TelegramLink | null; onStart: () => void; busy: boolean }) {
  if (!link) {
    return (
      <div className="mt-3 flex flex-col gap-2 rounded-md border border-dashed border-[var(--dashboard-border)] p-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-xs text-muted-foreground">Link your Telegram account so only you can talk to this bot.</p>
        <Button size="sm" onClick={onStart} disabled={busy}>
          {busy && <Loader2 className="animate-spin" />}
          Link my Telegram
        </Button>
      </div>
    )
  }
  return (
    <div className="mt-3 grid gap-2 rounded-md border border-[var(--dashboard-border)] p-3" aria-live="polite">
      <p className="text-xs">Open the bot and press Start. This link works once, for 10 minutes.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" asChild>
          <a href={link.url} target="_blank" rel="noreferrer">
            <ExternalLink />
            Open in Telegram
          </a>
        </Button>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          Waiting for you to press Start…
        </span>
      </div>
      <p className="break-all font-mono text-[0.7rem] text-muted-foreground">{link.url}</p>
    </div>
  )
}

export function TelegramPanel() {
  const [status, setStatus] = useState<TelegramStatus | null>(null)
  const [loadError, setLoadError] = useState('')
  const [link, setLink] = useState<TelegramLink | null>(null)
  const [busy, setBusy] = useState<'link' | 'unlink' | 'disconnect' | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      setStatus(await getTelegram(signal))
      setLoadError('')
    } catch (caught) {
      if (!signal?.aborted) setLoadError(errorText(caught, 'Could not load Telegram.'))
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    return () => controller.abort()
  }, [load])

  // While a link is open, watch for the chat to appear.
  const linked = Boolean(status?.chat)
  useEffect(() => {
    if (!link || linked) return
    const timer = window.setInterval(() => void load(), LINK_POLL_MS)
    const expiry = window.setTimeout(() => setLink(null), Math.max(0, new Date(link.expires_at).getTime() - Date.now()))
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(expiry)
    }
  }, [link, linked, load])
  useEffect(() => {
    if (linked) setLink(null)
  }, [linked])

  async function act(kind: 'link' | 'unlink' | 'disconnect') {
    setBusy(kind)
    setError('')
    try {
      if (kind === 'link') setLink(await startTelegramLink())
      else if (kind === 'unlink') setStatus(await unlinkTelegramChat())
      else {
        await disconnectTelegram()
        setStatus({ bot: null, chat: null, listening: false })
        setLink(null)
      }
    } catch (caught) {
      setError(errorText(caught, 'Something went wrong. Try again.'))
    } finally {
      setBusy(null)
    }
  }

  const bot = status?.bot
  return (
    <Panel className="p-4">
      <div className="flex items-start gap-3">
        <IconTile>
          <ChannelIcon channel="telegram" size={18} />
        </IconTile>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-medium">Telegram</h2>
            {status && (bot ? status.chat ? <StatusBadge tone="success">Linked</StatusBadge> : <StatusBadge tone="warning">Not linked</StatusBadge> : <StatusBadge tone="muted">Not connected</StatusBadge>)}
          </div>
          <p className="mt-1 text-[0.8125rem] text-muted-foreground">Talk to your agent from your own Telegram bot, and get its notifications and approvals there.</p>
        </div>
      </div>

      {loadError && (
        <p role="alert" className="mt-3 text-xs text-danger">
          {loadError}
        </p>
      )}
      {status && !bot && <ConnectBot onConnected={setStatus} />}
      {bot && (
        <>
          <dl className="mt-4 divide-y divide-[var(--phoson-hairline)] border-t border-[var(--phoson-hairline)]">
            <DetailRow label="Bot">
              <a href={bot.url} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                @{bot.username}
              </a>
            </DetailRow>
            {status.chat && <DetailRow label="Linked account">{status.chat.name}</DetailRow>}
            {status.chat && <DetailRow label="Linked since">{relativeTime(status.chat.linked_at)}</DetailRow>}
          </dl>
          {!status.listening && (
            <p className="mt-3 flex items-start gap-2 rounded-md bg-[var(--phoson-surface-2)] p-2 text-xs text-muted-foreground">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <span>
                The Telegram listener is not running, so messages to the bot are not received yet. Start the <code className="font-mono">telegram</code> service.
              </span>
            </p>
          )}
          <p className="mt-3 text-xs text-muted-foreground">
            Voice notes and spoken replies are set up in <Link to="?settings=voice" className="text-foreground underline underline-offset-2">Settings → Voice</Link>.
          </p>
          {!status.chat && <LinkChat link={link} onStart={() => void act('link')} busy={busy === 'link'} />}
          {error && (
            <p role="alert" className="mt-3 text-xs text-danger">
              {error}
            </p>
          )}
          <div className="mt-3 flex justify-end gap-2">
            {status.chat && (
              <Button variant="ghost" size="sm" onClick={() => void act('unlink')} disabled={busy !== null}>
                Unlink account
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => void act('disconnect')} disabled={busy !== null}>
              Disconnect bot
            </Button>
          </div>
        </>
      )}
    </Panel>
  )
}
