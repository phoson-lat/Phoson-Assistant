import { useEffect, useRef, type ComponentType, type ReactNode } from 'react'
import { NavLink } from 'react-router-dom'
import { Bot, ListChecks, LogOut, Plug, Radio, Search, Settings, SquarePen, Wrench, X } from 'lucide-react'

import { PhosonLogo } from '@/components/phoson-logo'
import { ChannelIcon } from '@/components/channel-icon'
import { ThemeToggle } from '@/components/theme-toggle'
import { UserAvatar } from '@/components/user-avatar'
import { useSettingsDialog } from '@/features/settings/SettingsDialog'
import { relativeTime, useConversations } from '@/lib/conversations'
import type { ChannelId } from '@/lib/sample-data'
import { useSession } from '@/lib/session'
import { useThreads } from '@/lib/threads'
import { cn } from '@/lib/utils'

/* ── Building blocks (mirroring Phoson-Desktop's features/sidebar.tsx) ───── */

type IconType = ComponentType<{ className?: string }>

export function IconButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  className,
}: {
  icon: IconType
  label: string
  onClick?: () => void
  disabled?: boolean
  className?: string
}) {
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

const rowClass = (active?: boolean) =>
  cn(
    'group flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[0.8125rem] transition-colors',
    active ? 'bg-[var(--phoson-surface-2)] text-foreground' : 'text-foreground/85 dashboard-hover',
  )

type SidebarItem = { id: string; title: string; channel: ChannelId; updated: string; unread?: boolean }

function NavRow({ to, icon: Icon, label, onNavigate }: { to: string; icon: IconType; label: string; onNavigate?: () => void }) {
  return (
    <NavLink to={to} onClick={onNavigate} className={({ isActive }) => rowClass(isActive)}>
      <Icon className="size-[1.05rem] shrink-0 opacity-80" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </NavLink>
  )
}

function SectionLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pb-1 pt-4 text-[0.7rem] font-medium text-muted-foreground">{children}</div>
}

/* ── Sidebar ─────────────────────────────────────────────────────────────── */

interface AppSidebarProps {
  /** Responsive: on small screens the sidebar is an overlay drawer. */
  mobile?: boolean
  open?: boolean
  onDismiss?: () => void
}

export function AppSidebar({ mobile = false, open = false, onDismiss }: AppSidebarProps) {
  const { user, signOut, avatarUrl } = useSession()
  const { threads } = useThreads()
  const { conversations } = useConversations()
  // Signed in: the real conversations; development preview: the sample threads.
  const items: SidebarItem[] = user
    ? conversations.map(item => ({ id: String(item.id), title: item.title, channel: 'web', updated: relativeTime(item.updatedAt) }))
    : threads
  const { section: settingsSection, open: openSettings } = useSettingsDialog()
  // Close the mobile drawer with Escape (in addition to the overlay).
  useEffect(() => {
    if (!mobile || !open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onDismiss?.()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobile, open, onDismiss])

  // A closed drawer stays out of the tab order. React 18 has no typed `inert` prop.
  const asideRef = useRef<HTMLElement>(null)
  const hidden = mobile && !open
  useEffect(() => {
    asideRef.current?.toggleAttribute('inert', hidden)
  }, [hidden])

  const onNavigate = mobile ? onDismiss : undefined

  return (
    <>
      {mobile && open && <div className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px]" onClick={onDismiss} aria-hidden />}

      <aside
        aria-label="Main navigation"
        ref={asideRef}
        aria-hidden={hidden}
        className={cn(
          'app-sidebar dashboard-panel w-64 shrink-0 overflow-hidden',
          mobile && 'fixed inset-y-0 left-0 z-50 transition-transform duration-200 ease-out',
          mobile && (open ? 'translate-x-0' : '-translate-x-full'),
        )}
      >
        <div className="flex h-full w-full flex-col border-r border-[var(--dashboard-border)]">
          <div className="flex items-center gap-1 px-3 pb-1 pt-3">
            <div className="flex min-w-0 flex-1 items-baseline gap-2 pl-1">
              <span className="text-sm font-semibold tracking-tight">Phoson</span>
              <span className="truncate text-[0.7rem] text-muted-foreground">Assistant</span>
            </div>
            <IconButton icon={Search} label="Search (coming soon)" disabled />
            {mobile && <IconButton icon={X} label="Close navigation" onClick={onDismiss} />}
          </div>

          <div className="space-y-0.5 px-2 pb-1 pt-1">
            <NavLink to="/chat" end onClick={onNavigate} className={({ isActive }) => cn(rowClass(isActive), 'text-foreground')}>
              <SquarePen className="size-[1.05rem] shrink-0 opacity-80" />
              <span className="min-w-0 flex-1 truncate">New chat</span>
            </NavLink>
          </div>

          <nav aria-label="Workspace" className="space-y-0.5 px-2 pb-1">
            <NavRow to="/agents" icon={Bot} label="Agents" onNavigate={onNavigate} />
            <NavRow to="/tasks" icon={ListChecks} label="Tasks" onNavigate={onNavigate} />
            <NavRow to="/channels" icon={Radio} label="Channels" onNavigate={onNavigate} />
            <NavRow to="/tools" icon={Wrench} label="Tools" onNavigate={onNavigate} />
            <NavRow to="/integrations" icon={Plug} label="Integrations" onNavigate={onNavigate} />
          </nav>

          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            <SectionLabel>Conversations</SectionLabel>
            <nav aria-label="Conversations" className="space-y-0.5">
              {items.length === 0 && <p className="px-2.5 py-1.5 text-xs text-muted-foreground">No conversations yet.</p>}
              {items.map(thread => (
                <NavLink key={thread.id} to={`/chat/${thread.id}`} onClick={onNavigate} title={thread.title} className={({ isActive }) => rowClass(isActive)}>
                  <ChannelIcon channel={thread.channel} size={15} />
                  <span className={cn('min-w-0 flex-1 truncate', thread.unread && 'font-medium text-foreground')}>{thread.title}</span>
                  {thread.unread ? (
                    <span className="size-1.5 shrink-0 rounded-full bg-violet" aria-label="Unread" />
                  ) : (
                    <span className="shrink-0 text-[0.62rem] text-muted-foreground">{thread.updated}</span>
                  )}
                </NavLink>
              ))}
            </nav>
          </div>

          {/* Footer: identity + theme and settings */}
          <div className="flex items-center gap-0.5 border-t border-[var(--dashboard-border)] px-2 py-2">
            {user ? (
              <UserAvatar name={user.display_name} src={avatarUrl} />
            ) : (
              <div className="grid size-7 shrink-0 place-items-center rounded-full border border-[var(--dashboard-border)]">
                <PhosonLogo size={16} showText={false} />
              </div>
            )}
            <div className="min-w-0 flex-1 pl-2 leading-tight">
              <div className="truncate text-[0.72rem]">{user?.display_name ?? 'Preview'}</div>
              <div className="truncate text-[0.62rem] text-muted-foreground">{user?.email ?? 'Not signed in'}</div>
            </div>
            <ThemeToggle />
            <button
              type="button"
              onClick={() => {
                onNavigate?.()
                openSettings()
              }}
              title="Settings"
              aria-label="Settings"
              aria-haspopup="dialog"
              className={cn(
                'grid size-8 shrink-0 place-items-center rounded-lg transition-colors dashboard-hover hover:text-foreground',
                settingsSection ? 'bg-[var(--phoson-surface-2)] text-foreground' : 'text-muted-foreground',
              )}
            >
              <Settings className="size-[1.05rem]" />
            </button>
            <button
              type="button"
              onClick={() => void signOut()}
              title={user ? 'Sign out' : 'Leave preview'}
              aria-label={user ? 'Sign out' : 'Leave preview'}
              className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground transition-colors dashboard-hover hover:text-foreground"
            >
              <LogOut className="size-[1.05rem]" />
            </button>
          </div>
        </div>
      </aside>
    </>
  )
}
