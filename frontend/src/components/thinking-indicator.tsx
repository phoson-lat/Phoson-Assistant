import type { ComponentType, CSSProperties } from 'react'
import { Brain } from 'lucide-react'

import { cn } from '@/lib/utils'

/** Text with a moving light sweep, for "working on it" labels (Phoson-Desktop's reasoning.tsx). */
export const shimmerTextStyle: CSSProperties = {
  backgroundImage: 'linear-gradient(90deg, var(--muted-foreground) 0%, var(--foreground) 50%, var(--muted-foreground) 100%)',
  backgroundSize: '200% 100%',
  backgroundClip: 'text',
  WebkitBackgroundClip: 'text',
  color: 'transparent',
  animation: 'phoson-shimmer 1.6s linear infinite',
}

/**
 * "Thinking…" while the model has produced nothing yet, from Phoson-Desktop:
 * a light sweep and animated dots. `label` replaces the text for other states.
 */
export function ThinkingIndicator({ label = 'Thinking', icon: Icon = Brain, className }: { label?: string; icon?: ComponentType<{ className?: string }>; className?: string }) {
  return (
    <div className={cn('flex items-center gap-2 py-1', className)} aria-live="polite" aria-busy>
      <Icon className="size-4 shrink-0 animate-pulse text-violet" />
      <span className="flex items-center text-sm font-medium">
        <span style={shimmerTextStyle}>{label}</span>
        <span className="phoson-dots ml-0.5 flex text-violet" aria-hidden>
          <span>.</span>
          <span>.</span>
          <span>.</span>
        </span>
      </span>
    </div>
  )
}
