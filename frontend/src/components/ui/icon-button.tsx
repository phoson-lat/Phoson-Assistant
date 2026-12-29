import type { ComponentType } from 'react'

import { cn } from '@/lib/utils'

/** A quiet square button that is only an icon; the label names it and shows as its tooltip. */
export function IconButton({ icon: Icon, label, onClick, disabled, className }: { icon: ComponentType<{ className?: string }>; label: string; onClick?: () => void; disabled?: boolean; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors dashboard-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-50',
        className,
      )}
    >
      <Icon className="size-[1.05rem]" />
    </button>
  )
}
