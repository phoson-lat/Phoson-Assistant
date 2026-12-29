import type { ComponentProps } from 'react'
import { ArrowDown } from 'lucide-react'
import { MessageScroller as Primitive } from '@shadcn/react/message-scroller'

import { cn } from '@/lib/utils'

/*
 * A chat thread's scroll, after shadcn's Message Scroller. It follows a reply while the
 * reader is at the end, lets go when they scroll up, and brings a new question near the
 * top so its answer is read from the start. The behaviour is @shadcn/react's; the looks
 * are ours.
 */

export function MessageScroller({ children, className, contentClassName }: { children: ComponentProps<typeof Primitive.Content>['children']; className?: string; contentClassName?: string }) {
  return (
    <Primitive.Provider autoScroll defaultScrollPosition="end">
      <Primitive.Root className={cn('relative flex min-h-0 min-w-0 flex-1 flex-col', className)}>
        <Primitive.Viewport className="min-h-0 flex-1 overflow-y-auto overscroll-contain data-pending-scroll:invisible">
          <Primitive.Content className={cn('mx-auto flex max-w-3xl flex-col gap-6 px-4 py-6', contentClassName)}>{children}</Primitive.Content>
        </Primitive.Viewport>
        <Primitive.Button
          aria-label="Jump to latest"
          title="Jump to latest"
          className="absolute bottom-3 left-1/2 grid size-8 -translate-x-1/2 place-items-center rounded-full border border-hairline bg-[var(--phoson-surface)] text-muted-foreground shadow-md transition-opacity hover:text-foreground data-[active=false]:pointer-events-none data-[active=false]:opacity-0"
        >
          <ArrowDown className="size-4" />
        </Primitive.Button>
      </Primitive.Root>
    </Primitive.Provider>
  )
}

/** One turn of the thread. `anchor` marks the reader's own: a new one moves near the top. */
export function MessageScrollerItem({ id, anchor = false, children }: { id: string; anchor?: boolean; children: ComponentProps<'div'>['children'] }) {
  return (
    <Primitive.Item messageId={id} scrollAnchor={anchor} className="min-w-0">
      {children}
    </Primitive.Item>
  )
}
