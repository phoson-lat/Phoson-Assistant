import type { ReactNode } from 'react'

import { IconTile, Panel } from '@/components/page'

/** One connectable service: a header with its status and action, then full-width content. */
export function IntegrationCard({ icon, title, status, description, action, children }: {
  icon: ReactNode
  title: string
  status?: ReactNode
  description: ReactNode
  action?: ReactNode
  children?: ReactNode
}) {
  return (
    <Panel className="min-w-0 p-4 sm:p-5">
      <div className="flex flex-wrap items-start gap-3">
        <IconTile>{icon}</IconTile>
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium">{title}</h3>
            {status}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
      {children}
    </Panel>
  )
}
