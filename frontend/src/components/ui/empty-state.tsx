import type { ComponentProps } from 'react'

import { cn } from '@/lib/utils'

/** A dashed box that says there is nothing here yet, or why. */
export function EmptyState({ className, ...props }: ComponentProps<'div'>) {
  return <div className={cn('rounded-xl border border-dashed border-hairline p-6 text-center text-xs text-muted-foreground', className)} {...props} />
}
