import { useState } from 'react'
import { ArrowUpCircle, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { IconButton } from '@/components/ui/icon-button'
import { useSettingsDialog } from '@/features/settings/SettingsDialog'
import { useVersionCheck } from '@/lib/use-version-check'

const DISMISSED_KEY = 'phoson.update.dismissed'

const dismissedVersion = () => {
  try {
    return localStorage.getItem(DISMISSED_KEY)
  } catch {
    return null
  }
}

/** The newer release, told at the foot of the sidebar; the collapsed rail shows only its icon. */
export function SidebarUpdate({ rail = false, onNavigate }: { rail?: boolean; onNavigate?: () => void }) {
  const { versionInfo } = useVersionCheck()
  const { open } = useSettingsDialog()
  const [dismissed, setDismissed] = useState(dismissedVersion)
  const latest = versionInfo?.latest

  if (!versionInfo?.update_available || !latest) return null

  const show = () => {
    onNavigate?.()
    open('about')
  }

  // The rail's icon stays even when dismissed: it takes no room.
  if (rail) return <IconButton icon={ArrowUpCircle} label={`Update to ${latest}`} onClick={show} className="text-violet" />
  if (dismissed === latest) return null

  const dismiss = () => {
    setDismissed(latest)
    try {
      localStorage.setItem(DISMISSED_KEY, latest)
    } catch {
      // Without storage it comes back on reload.
    }
  }

  return (
    <div role="status" className="mx-2 mb-2 rounded-lg border border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)] p-2.5">
      <div className="flex items-start gap-2">
        <ArrowUpCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-violet" />
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium">Version {latest} is available</p>
          {versionInfo.current !== 'unknown' && <p className="text-2xs text-muted-foreground">You have {versionInfo.current}</p>}
        </div>
        <IconButton icon={X} label="Dismiss update notice" onClick={dismiss} className="-mt-1 -mr-1 size-6" />
      </div>
      <Button size="sm" className="mt-2 h-7 w-full text-xs" onClick={show}>
        View update
      </Button>
    </div>
  )
}
