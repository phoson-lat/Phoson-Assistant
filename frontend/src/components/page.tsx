import { useState, type ComponentType, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'

import { cn } from '@/lib/utils'

/* Shared page primitives so every screen uses the same Phoson-Desktop rhythm. */

export function Page({ children, className, labelledBy }: { children: ReactNode; className?: string; labelledBy?: string }) {
  return (
    <section className={cn('mx-auto w-full max-w-5xl px-4 py-8 sm:px-8 sm:py-10', className)} aria-labelledby={labelledBy}>
      {children}
    </section>
  )
}

export function PageHeader({
  id = 'page-title',
  eyebrow,
  title,
  subtitle,
  action,
}: {
  id?: string
  eyebrow?: ReactNode
  title: string
  subtitle: string
  action?: ReactNode
}) {
  return (
    <div className="phoson-text-in flex flex-wrap items-end justify-between gap-4">
      <div className="space-y-1">
        {eyebrow && <p className="text-xs text-muted-foreground">{eyebrow}</p>}
        <h1 id={id} className="text-3xl font-semibold tracking-tight">
          {title}
        </h1>
        <p className="text-sm text-muted-foreground">{subtitle}</p>
      </div>
      {action}
    </div>
  )
}

export function SectionTitle({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h2 className="text-base font-medium">{title}</h2>
        {hint && <p className="text-[0.8125rem] text-muted-foreground">{hint}</p>}
      </div>
      {action}
    </div>
  )
}

/** Flat hairline surface, the basic container in the Phoson theme. */
export function Panel({ children, className, muted }: { children: ReactNode; className?: string; muted?: boolean }) {
  return (
    <div
      className={cn(
        'rounded-[var(--radius)] border border-[var(--phoson-hairline)]',
        muted ? 'bg-[var(--phoson-surface-2)]' : 'bg-[var(--phoson-surface)]',
        className,
      )}
    >
      {children}
    </div>
  )
}

/** Square icon tile used for agents, channels, integrations and tools. */
export function IconTile({ icon: Icon, className, children }: { icon?: ComponentType<{ className?: string }>; className?: string; children?: ReactNode }) {
  return (
    <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)]">
      {Icon ? <Icon className={cn('size-4 text-muted-foreground', className)} /> : children}
    </div>
  )
}

export type Tone = 'success' | 'warning' | 'danger' | 'violet' | 'muted'

const dotTone: Record<Tone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  danger: 'bg-danger',
  violet: 'bg-violet',
  muted: 'bg-muted-foreground',
}

/** Pill badge with a status dot (uses the Desktop `[data-slot="badge"]` style). */
export function StatusBadge({ tone, children, className }: { tone: Tone; children: ReactNode; className?: string }) {
  return (
    <span data-slot="badge" className={cn('inline-flex w-fit shrink-0 items-center gap-1.5 py-0.5 text-xs whitespace-nowrap', className)}>
      <span className={cn('size-1.5 rounded-full', dotTone[tone])} />
      {children}
    </span>
  )
}

export function SoonBadge() {
  return <span data-slot="badge" className="inline-flex shrink-0 items-center py-0.5 text-[0.65rem]">Soon</span>
}

/** Dismissible status line for preview-only actions. */
export function Notice({ message, onDismiss, className }: { message: string; onDismiss: () => void; className?: string }) {
  if (!message) return null
  return (
    <div
      role="status"
      className={cn(
        'flex items-center gap-2 rounded-[var(--radius)] border border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)] px-3 py-2 text-[0.8125rem]',
        className,
      )}
    >
      <Check className="size-3.5 shrink-0 text-violet-soft" />
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss message"
        className="grid size-6 place-items-center rounded-md text-muted-foreground dashboard-hover hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}

export function useNotice() {
  const [notice, setNotice] = useState('')
  return { notice, setNotice, clear: () => setNotice('') }
}

export function PreviewFootnote({ children = 'This is a frontend preview; changes are not saved.' }: { children?: ReactNode }) {
  return <p className="mt-8 text-center text-xs text-muted-foreground">{children}</p>
}

/** Segmented control with Desktop's flat styling. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = 'sm',
  disabled = false,
}: {
  value: T
  disabled?: boolean
  options: { value: T; label: string; tone?: string }[]
  onChange: (value: T) => void
  label: string
  size?: 'sm' | 'xs'
}) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex shrink-0 rounded-lg border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] p-0.5">
      {options.map(option => {
        const active = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              'rounded-md px-2.5 transition-colors',
              size === 'sm' ? 'py-1 text-xs' : 'py-0.5 text-[0.7rem]',
              active ? cn('bg-[var(--phoson-surface)] text-foreground shadow-xs', option.tone) : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

/** Hairline stat tile for summary rows. */
export function Stat({ label, value, tone }: { label: string; value: ReactNode; tone?: Tone }) {
  return (
    <Panel className="px-4 py-3">
      <div className="flex items-center gap-1.5 text-[0.72rem] text-muted-foreground">
        {tone && <span className={cn('size-1.5 rounded-full', dotTone[tone])} />}
        {label}
      </div>
      <div className="mt-1 text-xl font-semibold tabular-nums tracking-tight">{value}</div>
    </Panel>
  )
}
