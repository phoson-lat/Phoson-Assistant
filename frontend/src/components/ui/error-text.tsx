import type { ComponentProps } from 'react'

import { cn } from '@/lib/utils'

/** What went wrong, next to what was being done; announced to screen readers. */
export function ErrorText({ className, ...props }: ComponentProps<'p'>) {
  return <p role="alert" className={cn('text-xs text-danger', className)} {...props} />
}
