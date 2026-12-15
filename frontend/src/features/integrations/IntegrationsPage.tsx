import { FolderTree } from 'lucide-react'

import { BrandLogo } from '@/components/brand-logo'
import { IconTile, Notice, Page, PageHeader, Panel, SectionTitle, SoonBadge, useNotice } from '@/components/page'
import { integrations } from '@/lib/sample-data'
import { GitHubPanel } from './GitHubPanel'

// Services planned after GitHub; listed so the direction is visible, not connectable yet.
const upcoming = integrations.filter(item => item.id !== 'github')

export default function IntegrationsPage() {
  const { notice, setNotice, clear } = useNotice()

  return (
    <Page labelledBy="page-title">
      <PageHeader title="Integrations" subtitle="Connect services so agents can read, act and react to their events." />

      <Notice message={notice} onDismiss={clear} className="mt-6" />

      <div className="mt-8">
        <SectionTitle title="Available" hint="Permissions for the tools each service provides are managed in Tools." />
        <div className="mt-4 grid gap-3 lg:grid-cols-2">
          <GitHubPanel onNotice={setNotice} />
        </div>
      </div>

      <div className="mt-10">
        <SectionTitle title="Coming later" />
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {upcoming.map(item => (
            <Panel key={item.id} muted className="flex items-start gap-3 p-4">
              <IconTile>
                <BrandLogo id={item.id} size={18} fallback={FolderTree} />
              </IconTile>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-medium">{item.name}</h3>
                  <SoonBadge />
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground">{item.description}</p>
              </div>
            </Panel>
          ))}
        </div>
      </div>
    </Page>
  )
}
