import { cn } from '@/lib/utils'

export function initialsOf(name: string) {
  return (
    name
      .trim()
      .split(/\s+/)
      .map(part => part[0])
      .join('')
      .slice(0, 2)
      .toUpperCase() || '?'
  )
}

/** Profile photo when there is one, otherwise the name's initials. */
export function UserAvatar({ name, src, size = 28, className }: { name: string; src?: string | null; size?: number; className?: string }) {
  return (
    <span
      className={cn('grid shrink-0 place-items-center overflow-hidden rounded-full border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] font-medium', className)}
      style={{ width: size, height: size, fontSize: Math.max(10, Math.round(size * 0.36)) }}
      aria-hidden
    >
      {src ? <img src={src} alt="" className="size-full object-cover" /> : initialsOf(name)}
    </span>
  )
}
