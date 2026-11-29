import { useMemo, useState } from 'react'
import { FolderTree, Plus, Search, Server } from 'lucide-react'

import { BrandLogo } from '@/components/brand-logo'
import { IconTile, Notice, Page, PageHeader, Panel, PreviewFootnote, SectionTitle, Segmented, StatusBadge, useNotice } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { integrations, type Integration, type IntegrationCategory } from '@/lib/sample-data'

function IntegrationLogo({ id }: { id: string }) {
  return (
    <IconTile>
      <BrandLogo id={id} size={18} fallback={FolderTree} />
    </IconTile>
  )
}

function ConnectedCard({ integration, onAction }: { integration: Integration; onAction: (message: string) => void }) {
  const connected = integration.connected!
  return (
    <Panel className="flex flex-col p-4">
      <div className="flex items-start gap-3">
        <IntegrationLogo id={integration.id} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{integration.name}</h3>
            <StatusBadge tone="success">Connected</StatusBadge>
          </div>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {connected.account} · since {connected.since}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {connected.scopes.map(scope => (
          <span key={scope} data-slot="badge" className="py-0.5 text-[0.65rem]">
            {scope}
          </span>
        ))}
      </div>
      <div className="mt-4 flex justify-end gap-2 border-t border-[var(--phoson-hairline)] pt-3">
        <Button variant="ghost" size="sm" onClick={() => onAction(`${integration.name} is sample data and cannot be disconnected.`)}>
          Disconnect
        </Button>
        <Button variant="outline" size="sm" onClick={() => onAction(`Managing ${integration.name} is a preview and is not saved.`)}>
          Manage
        </Button>
      </div>
    </Panel>
  )
}

type Filter = 'All' | IntegrationCategory

export default function IntegrationsPage() {
  const { notice, setNotice, clear } = useNotice()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<Filter>('All')

  const connected = integrations.filter(item => item.connected)
  const available = useMemo(() => {
    const q = query.trim().toLowerCase()
    return integrations.filter(
      item => !item.connected && (category === 'All' || item.category === category) && (!q || `${item.name} ${item.description}`.toLowerCase().includes(q)),
    )
  }, [query, category])

  return (
    <Page labelledBy="page-title">
      <PageHeader
        eyebrow={`${connected.length} connected`}
        title="Integrations"
        subtitle="Connect third-party services so agents can read, act and react to their events."
        action={
          <Button variant="outline" onClick={() => setNotice('Adding a custom MCP server is a preview and is not connected to a backend.')}>
            <Server />
            Add MCP server
          </Button>
        }
      />

      <Notice message={notice} onDismiss={clear} className="mt-6" />

      <div className="mt-8">
        <SectionTitle title="Connected" hint="Permissions for the tools each service provides are managed in Tools." />
        <div className="phoson-stagger mt-4 grid gap-3 md:grid-cols-2">
          {connected.map(item => (
            <ConnectedCard key={item.id} integration={item} onAction={setNotice} />
          ))}
        </div>
      </div>

      <div className="mt-10 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <h2 className="text-base font-medium">Available</h2>
          <p className="text-[0.8125rem] text-muted-foreground">Services ready to connect with OAuth, an API token or an MCP server.</p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <label className="relative sm:w-52">
            <span className="sr-only">Search integrations</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search integrations..." className="h-8 pl-8 text-xs md:text-xs" />
          </label>
          <div className="overflow-x-auto">
            <Segmented<Filter>
              label="Filter by category"
              value={category}
              onChange={setCategory}
              options={(['All', 'Productivity', 'Development', 'Communication', 'Data'] as Filter[]).map(value => ({ value, label: value }))}
            />
          </div>
        </div>
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {available.map(item => (
          <Panel key={item.id} className="flex flex-col p-4">
            <div className="flex items-start gap-3">
              <IntegrationLogo id={item.id} />
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-medium">{item.name}</h3>
                <p className="text-[0.7rem] text-muted-foreground">
                  {item.category} · {item.auth}
                </p>
              </div>
            </div>
            <p className="mt-3 flex-1 text-xs text-muted-foreground">{item.description}</p>
            <Button variant="outline" size="sm" className="mt-4 w-full" onClick={() => setNotice(`Connecting ${item.name} is a preview and is not connected to a backend.`)}>
              <Plus />
              Connect
            </Button>
          </Panel>
        ))}
        {available.length === 0 && (
          <Panel className="flex min-h-32 items-center justify-center text-sm text-muted-foreground sm:col-span-2 lg:col-span-3">No integrations match your filters.</Panel>
        )}
      </div>

      <PreviewFootnote />
    </Page>
  )
}
