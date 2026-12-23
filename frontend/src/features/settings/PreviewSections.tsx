import { useTheme } from 'next-themes'
import { AlertTriangle, Download, Monitor, Moon, Sun } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { SectionTitle } from './controls'

/* Sections without a server API yet: they work in the page but nothing is saved. */

export function AppearanceSection() {
  const { theme, setTheme } = useTheme()
  const options = [
    { value: 'light', label: 'Light', icon: Sun },
    { value: 'dark', label: 'Dark', icon: Moon },
    { value: 'system', label: 'System', icon: Monitor },
  ]
  return (
    <div className="space-y-5">
      <SectionTitle title="Appearance" hint="Applies immediately and is remembered in this browser." />
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-2">
        {options.map(({ value, label, icon: Icon }) => {
          const active = theme === value
          return (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => setTheme(value)}
              className={cn(
                'flex flex-col items-center gap-2 rounded-xl border px-3 py-4 text-xs transition-colors',
                active ? 'border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)] text-foreground' : 'border-[var(--phoson-hairline)] text-muted-foreground dashboard-hover hover:text-foreground',
              )}
            >
              <Icon className={cn('size-4', active && 'text-violet')} />
              {label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function DataSection({ onAction }: { onAction: (message: string) => void }) {
  return (
    <div className="space-y-5">
      <SectionTitle title="Data" hint="Configuration and conversations live in PostgreSQL; shared memory is stored as Markdown." />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" size="sm" onClick={() => onAction('Export to JSON is a preview; no file was created.')}>
          <Download />
          Export JSON
        </Button>
        <Button variant="outline" size="sm" onClick={() => onAction('Export to Markdown is a preview; no file was created.')}>
          <Download />
          Export Markdown
        </Button>
      </div>
      <div className="flex gap-2.5 rounded-xl border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] p-3 text-xs">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
        <p className="text-muted-foreground">
          <span className="font-medium text-foreground">Backups are not included.</span> You are responsible for backing up the server's data volumes.
        </p>
      </div>
      <div className="space-y-2 border-t border-[var(--phoson-hairline)] pt-5">
        <p className="text-xs font-medium text-danger">Danger zone</p>
        <div className="flex flex-col gap-3 rounded-xl border border-danger/35 p-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-xs">Delete all conversations</p>
            <p className="text-[0.68rem] text-muted-foreground">Shared memory is kept.</p>
          </div>
          <Button variant="outline" size="sm" className="border-danger/40 text-danger hover:bg-danger/10 hover:text-danger" onClick={() => onAction('Deleting conversations is disabled in the preview.')}>
            Delete conversations
          </Button>
        </div>
      </div>
    </div>
  )
}
