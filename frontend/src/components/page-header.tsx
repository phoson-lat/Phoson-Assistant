import { createContext, useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/*
 * Lets a page put its own title and actions in the app's top bar, so the bar and a
 * page header are one row instead of two. Outside the app layout (tests, embeds) the
 * page renders its own row.
 */

type Slots = { title: HTMLElement | null; actions: HTMLElement | null }

const PageHeaderSlots = createContext<Slots | null>(null)

/** The app bar's slots, as callback refs for the elements that hold them. */
export function usePageHeaderSlots() {
  const [title, setTitle] = useState<HTMLElement | null>(null)
  const [actions, setActions] = useState<HTMLElement | null>(null)
  return { slots: { title, actions }, titleRef: setTitle, actionsRef: setActions }
}

export function PageHeaderProvider({ slots, children }: { slots: Slots; children: ReactNode }) {
  return <PageHeaderSlots.Provider value={slots}>{children}</PageHeaderSlots.Provider>
}

/** A page's title (its h1) and actions, shown in the app bar. */
export function PageHeader({ title, actions, titleId }: { title: string; actions?: ReactNode; titleId?: string }) {
  const slots = useContext(PageHeaderSlots)
  const heading = (
    <h1 id={titleId} className="min-w-0 truncate text-xs font-medium text-foreground" title={title}>
      {title}
    </h1>
  )
  if (!slots) {
    return (
      <div className="flex items-center gap-2 border-b border-[var(--dashboard-border)] px-4 py-2.5">
        <div className="min-w-0 flex-1">{heading}</div>
        {actions}
      </div>
    )
  }
  return (
    <>
      {slots.title && createPortal(heading, slots.title)}
      {slots.actions && actions && createPortal(actions, slots.actions)}
    </>
  )
}
