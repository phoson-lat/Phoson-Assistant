import { useTheme } from 'next-themes'
import { Monitor, Moon, Sun } from 'lucide-react'

import { cn } from '@/lib/utils'
import { SectionTitle } from './controls'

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
