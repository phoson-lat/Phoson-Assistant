import { FolderTree } from 'lucide-react'
import { useCallback, useState } from 'react'

import { BrandLogo } from '@/components/brand-logo'
import { IconTile, Notice, Page, PageHeader, Panel, SectionTitle, SoonBadge, useNotice } from '@/components/page'
import { integrations } from '@/lib/sample-data'
import { useSession } from '@/lib/session'
import { GitHubPanel } from './GitHubPanel'
import { McpPanel } from './McpPanel'
import { OAuthPanel } from './OAuthPanel'

// Listed so the direction is visible, not connectable yet; the rest have their own cards.
const available = ['github', 'linear', 'notion', 'slack', 'gmail', 'google-calendar', 'google-drive']
const upcoming = integrations.filter(item => !available.includes(item.id))

export default function IntegrationsPage() {
  const { notice, setNotice, clear } = useNotice()
  // Bumped when a sign-in finishes, so the servers are listed again.
  const [returns, setReturns] = useState(0)
  const returned = useCallback(() => setReturns(count => count + 1), [])
  const { user } = useSession()

  return (
    <Page labelledBy="page-title">
      <PageHeader title="Integrations" subtitle="Connect services so agents can read, act and react to their events." />

      <Notice message={notice} onDismiss={clear} className="mt-6" />

      <div className="mt-8">
        <SectionTitle title="Available" hint="Permissions for the tools each service provides are managed in Tools." />
        <div className="mt-4 grid grid-cols-1 gap-3">
          <GitHubPanel onNotice={setNotice} />
          {user?.is_admin && <OAuthPanel onNotice={setNotice} onReturn={returned} />}
          {user?.is_admin && <McpPanel onNotice={setNotice} version={returns} />}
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
