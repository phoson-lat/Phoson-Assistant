import { Link } from 'react-router'

import { ChannelIcon } from '@/components/channel-icon'
import { IconTile, Page, PageHeader, Panel } from '@/components/page'
import { Button } from '@/components/ui/button'
import { TelegramPanel } from './TelegramPanel'

export default function ChannelsPage() {
  return (
    <Page labelledBy="page-title">
      <PageHeader
        eyebrow="Where you talk to your agents"
        title="Channels"
        subtitle="Connect where you talk to your agents and receive approvals."
      />

      <div className="mt-8 grid gap-3 lg:grid-cols-2">
        <Panel className="p-4">
          <div className="flex items-start gap-3">
            <IconTile>
              <ChannelIcon channel="web" size={18} />
            </IconTile>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-medium">Web</h2>
                <span className="text-xs text-success">Built in</span>
              </div>
              <p className="mt-1 text-[0.8125rem] text-muted-foreground">This interface. Always available while the server is reachable.</p>
            </div>
          </div>
          <div className="mt-4 flex justify-end border-t border-[var(--phoson-hairline)] pt-3">
            <Button variant="ghost" size="sm" asChild>
              <Link to="/chat">Open chat</Link>
            </Button>
          </div>
        </Panel>

        <TelegramPanel />
      </div>
    </Page>
  )
}
