import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Plus } from 'lucide-react'

import { ChannelIcon } from '@/components/channel-icon'
import { IconTile, Notice, Page, PageHeader, Panel, PreviewFootnote, SectionTitle, SoonBadge, StatusBadge, useNotice } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { ApiError, createChannel, deleteChannel, getChannelCatalog, listChannels, patchChannel, type ChannelCatalogEntry, type Connector } from '@/lib/api'
import { useSession } from '@/lib/session'
import { channelLabel, threads, type ChannelKind } from '@/lib/sample-data'

const upcoming: { id: ChannelKind; description: string }[] = [
  { id: 'whatsapp', description: 'Chat with your agents from WhatsApp.' },
  { id: 'slack', description: 'Mention agents in your Slack workspace.' },
  { id: 'email', description: 'Forward email to an agent inbox.' },
  { id: 'discord', description: 'Talk to agents in Discord servers.' },
]

const threadCount = (channel: ChannelKind) => threads.filter(thread => thread.channel === channel).length

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2 text-[0.8125rem]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 truncate text-right">{children}</dd>
    </div>
  )
}

function ToggleRow({ id, label, hint, checked, onChange, disabled }: { id: string; label: string; hint: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div>
        <Label htmlFor={id} className="text-[0.8125rem] font-normal">
          {label}
        </Label>
        <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  )
}

function ChannelsPreview() {
  const { notice, setNotice, clear } = useNotice()
  const [approvals, setApprovals] = useState(true)
  const [proactive, setProactive] = useState(true)
  const [batching, setBatching] = useState('10s')
  const [defaultChannel, setDefaultChannel] = useState('telegram')

  return (
    <Page labelledBy="page-title">
      <PageHeader
        eyebrow="Where you talk to your agents"
        title="Channels"
        subtitle="Each conversation is a thread on a channel. Memory is shared across all of them."
        action={
          <Button onClick={() => setNotice('Adding channels is a preview and is not connected to a backend.')}>
            <Plus />
            Add channel
          </Button>
        }
      />

      <Notice message={notice} onDismiss={clear} className="mt-6" />

      <div className="mt-8 grid gap-3 lg:grid-cols-2">
        {/* Web: built in, always available */}
        <Panel className="p-4">
          <div className="flex items-start gap-3">
            <IconTile>
              <ChannelIcon channel="web" size={18} />
            </IconTile>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-medium">Web</h2>
                <StatusBadge tone="success">Built in</StatusBadge>
              </div>
              <p className="mt-1 text-[0.8125rem] text-muted-foreground">This interface. Always available while the server is reachable.</p>
            </div>
          </div>
          <dl className="mt-4 divide-y divide-[var(--phoson-hairline)] border-t border-[var(--phoson-hairline)]">
            <DetailRow label="Threads">{threadCount('web')}</DetailRow>
            <DetailRow label="Notifications">In-app</DetailRow>
          </dl>
          <div className="mt-3 flex justify-end">
            <Button variant="ghost" size="sm" asChild>
              <Link to="/chat">Open chat</Link>
            </Button>
          </div>
        </Panel>

        {/* Telegram: first external channel per the MVP scope */}
        <Panel className="p-4">
          <div className="flex items-start gap-3">
            <IconTile>
              <ChannelIcon channel="telegram" size={18} />
            </IconTile>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-medium">Telegram</h2>
                <StatusBadge tone="success">Connected</StatusBadge>
              </div>
              <p className="mt-1 text-[0.8125rem] text-muted-foreground">Talk to your agents from your phone or desktop Telegram app.</p>
            </div>
          </div>
          <dl className="mt-4 divide-y divide-[var(--phoson-hairline)] border-t border-[var(--phoson-hairline)]">
            <DetailRow label="Bot">@phoson_assistant_bot</DetailRow>
            <DetailRow label="Linked account">Administrator</DetailRow>
            <DetailRow label="Threads">{threadCount('telegram')}</DetailRow>
            <DetailRow label="Last message">Today 08:05</DetailRow>
          </dl>
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setNotice('Telegram is sample data and cannot be disconnected.')}>
              Disconnect
            </Button>
            <Button variant="outline" size="sm" onClick={() => setNotice('Telegram settings are a preview and are not saved.')}>
              Manage
            </Button>
          </div>
        </Panel>
      </div>

      <div className="mt-10">
        <SectionTitle title="Delivery" hint="How agents reach you outside of an active conversation." />
        <Panel className="mt-4 divide-y divide-[var(--phoson-hairline)] px-4">
          <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-[0.8125rem]">Default channel for notifications</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Proactive updates and task results. Replies always go to the thread they came from.</p>
            </div>
            <Select value={defaultChannel} onValueChange={setDefaultChannel}>
              <SelectTrigger className="h-8 w-full text-xs sm:w-40" aria-label="Default channel for notifications">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="telegram" className="text-xs">
                  Telegram
                </SelectItem>
                <SelectItem value="web" className="text-xs">
                  Web
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="text-[0.8125rem]">Message batching window</p>
              <p className="mt-0.5 text-xs text-muted-foreground">Messages sent close together are grouped into one turn.</p>
            </div>
            <Select value={batching} onValueChange={setBatching}>
              <SelectTrigger className="h-8 w-full text-xs sm:w-40" aria-label="Message batching window">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {['Off', '5s', '10s', '30s'].map(option => (
                  <SelectItem key={option} value={option} className="text-xs">
                    {option === 'Off' ? 'Off' : `${option.replace('s', '')} seconds`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <ToggleRow id="channel-approvals" label="Approvals from linked channels" hint="Approve or reject sensitive actions directly from Telegram." checked={approvals} onChange={setApprovals} />
          <ToggleRow id="channel-proactive" label="Proactive messages" hint="Let agents start conversations when something needs your attention." checked={proactive} onChange={setProactive} />
        </Panel>
      </div>

      <div className="mt-10">
        <SectionTitle title="More channels" hint="Planned after the first release." />
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {upcoming.map(channel => (
            <Panel key={channel.id} className="flex items-center gap-3 p-3">
              <IconTile>
                <ChannelIcon channel={channel.id} size={18} className="opacity-60 grayscale" />
              </IconTile>
              <div className="min-w-0 flex-1">
                <p className="text-[0.8125rem] font-medium">{channelLabel[channel.id]}</p>
                <p className="truncate text-xs text-muted-foreground">{channel.description}</p>
              </div>
              <SoonBadge />
            </Panel>
          ))}
        </div>
      </div>

      <PreviewFootnote />
    </Page>
  )
}

export default function ChannelsPage() {
  const { user } = useSession()
  return user ? <LiveChannels /> : <ChannelsPreview />
}

function LiveChannels() {
  const { notice, setNotice, clear } = useNotice()
  const [catalog, setCatalog] = useState<ChannelCatalogEntry[]>([])
  const [connections, setConnections] = useState<Connector[]>([])
  const [kind, setKind] = useState('telegram')
  const [name, setName] = useState('')
  const [secret, setSecret] = useState('')
  const [loading, setLoading] = useState(true)

  const fail = (caught: unknown) => setNotice(caught instanceof ApiError ? caught.message : 'Could not reach the server.')

  const load = () => {
    setLoading(true)
    return Promise.all([getChannelCatalog(), listChannels()])
      .then(([entries, rows]) => {
        setCatalog(entries)
        setConnections(rows)
        if (entries.length > 0) setKind(current => (entries.some(entry => entry.id === current) ? current : entries[0].id))
      })
      .catch(fail)
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const kindName = (id: string) => catalog.find(entry => entry.id === id)?.name ?? channelLabel[id as ChannelKind] ?? id

  const addChannel = async () => {
    try {
      await createChannel({
        kind,
        name: name.trim() || kindName(kind),
        secret: secret.trim() ? { token: secret.trim() } : undefined,
      })
      setName('')
      setSecret('')
      setNotice('Channel saved.')
      await load()
    } catch (caught) {
      fail(caught)
    }
  }

  return (
    <Page labelledBy="page-title">
      <PageHeader eyebrow="Where you talk to your agents" title="Channels" subtitle="Each conversation is a thread on a channel. Memory is shared across all of them." />
      <Notice message={notice} onDismiss={clear} className="mt-6" />

      <div className="mt-8 grid gap-3 lg:grid-cols-2">
        <Panel className="p-4">
          <div className="flex items-start gap-3">
            <IconTile>
              <ChannelIcon channel="web" size={18} />
            </IconTile>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-medium">Web</h2>
                <StatusBadge tone="success">Built in</StatusBadge>
              </div>
              <p className="mt-1 text-[0.8125rem] text-muted-foreground">This interface. Always available while the server is reachable.</p>
            </div>
          </div>
          <div className="mt-3 flex justify-end">
            <Button variant="ghost" size="sm" asChild>
              <Link to="/chat">Open chat</Link>
            </Button>
          </div>
        </Panel>

        {connections.map(row => (
          <Panel key={row.id} className="p-4">
            <div className="flex items-start gap-3">
              <IconTile>
                <ChannelIcon channel={row.kind as ChannelKind} size={18} />
              </IconTile>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-medium">{row.name}</h2>
                  <StatusBadge tone={row.enabled ? 'success' : 'muted'}>{row.enabled ? 'Enabled' : 'Disabled'}</StatusBadge>
                </div>
                <p className="mt-1 text-[0.8125rem] text-muted-foreground">
                  {kindName(row.kind)} · {row.has_secret ? 'secret stored' : 'no secret stored'}
                </p>
              </div>
              <Switch
                aria-label={`Enable ${row.name}`}
                checked={row.enabled}
                onCheckedChange={value => {
                  void patchChannel(row.id, { enabled: value })
                    .then(saved => setConnections(list => list.map(item => (item.id === row.id ? saved : item))))
                    .catch(fail)
                }}
              />
            </div>
            <div className="mt-3 flex justify-end">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  void deleteChannel(row.id)
                    .then(async () => {
                      setNotice('Channel disconnected.')
                      await load()
                    })
                    .catch(fail)
                }}
              >
                Disconnect
              </Button>
            </div>
          </Panel>
        ))}
        {!loading && connections.length === 0 && (
          <Panel className="flex min-h-28 items-center justify-center text-sm text-muted-foreground">No external channels connected yet. Add one below.</Panel>
        )}
      </div>

      <div className="mt-10">
        <SectionTitle title="Add channel" hint="Secrets are stored encrypted and never shown again." />
        <Panel className="mt-4 space-y-3 p-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="channel-kind" className="text-xs">
                Kind
              </Label>
              <Select value={kind} onValueChange={setKind}>
                <SelectTrigger id="channel-kind" className="h-9 w-full text-xs" aria-label="Channel kind">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {catalog.map(entry => (
                    <SelectItem key={entry.id} value={entry.id} className="text-xs">
                      {entry.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="channel-name" className="text-xs">
                Name
              </Label>
              <Input id="channel-name" value={name} onChange={event => setName(event.target.value)} placeholder={kindName(kind)} className="h-9 text-xs md:text-xs" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="channel-secret" className="text-xs">
                Bot token / secret
              </Label>
              <Input id="channel-secret" type="password" value={secret} onChange={event => setSecret(event.target.value)} placeholder="Optional" className="h-9 text-xs md:text-xs" />
            </div>
          </div>
          <div className="flex justify-end">
            <Button size="sm" onClick={() => void addChannel()} disabled={catalog.length === 0}>
              <Plus />
              Add channel
            </Button>
          </div>
        </Panel>
      </div>
    </Page>
  )
}
