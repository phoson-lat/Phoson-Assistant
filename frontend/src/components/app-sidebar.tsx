import { useEffect, useRef, type ComponentType, type ReactNode } from 'react'
import { NavLink } from 'react-router'
import { BookMarked, Bot, ListChecks, Loader2, LogOut, MessageSquare, PanelLeft, Plug, Radio, Search, Settings, SquarePen, Trash2, Wrench, X } from 'lucide-react'

import { PhosonLogo } from '@/components/phoson-logo'
import { ChannelIcon } from '@/components/channel-icon'
import { ThemeToggle } from '@/components/theme-toggle'
import { UserAvatar } from '@/components/user-avatar'
import { useDeleteConversation } from '@/features/chat/use-delete-conversation'
import { useSettingsDialog } from '@/features/settings/SettingsDialog'
import { relativeTime, useConversations } from '@/lib/conversations'
import type { ChannelId } from '@/lib/sample-data'
import { useSession } from '@/lib/session'
import { useThreads } from '@/lib/threads'
import { cn } from '@/lib/utils'

/* ── Building blocks (mirroring Phoson-Desktop's features/sidebar.tsx) ───── */

type IconType = ComponentType<{ className?: string }>

export function IconButton({ icon: Icon, label, onClick, disabled, className }: { icon: IconType; label: string; onClick?: () => void; disabled?: boolean; className?: string }) {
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

type SidebarItem = { id: string; title: string; channel: ChannelId | 'auto'; updated: string; unread?: boolean; deletable?: boolean }

/** The row's link: title, channel and either the unread dot or the last activity. */
function ConversationLink({ thread, onNavigate, trailing, reserve }: { thread: SidebarItem; onNavigate?: () => void; trailing?: ReactNode; reserve?: string }) {
  return (
    <NavLink to={`/chat/${thread.id}`} onClick={onNavigate} title={thread.title} className={({ isActive }) => cn(rowClass(isActive), reserve)}>
      <ChannelIcon channel={thread.channel} size={15} />
      <span className={cn('min-w-0 flex-1 truncate', thread.unread && 'font-medium text-foreground')}>{thread.title}</span>
      {thread.unread ? <span className="size-1.5 shrink-0 rounded-full bg-violet" aria-label="Unread" /> : trailing}
    </NavLink>
  )
}

/**
 * A server conversation the user can delete, with Phoson-Desktop's two-step confirm.
 * The delete button sits next to the link (a button inside a link is invalid HTML):
 * it shows on hover or keyboard focus, and always on touch screens.
 */
function DeletableConversation({ thread, onNavigate }: { thread: SidebarItem; onNavigate?: () => void }) {
  const { confirming, deleting, error, ask, cancel, confirm } = useDeleteConversation(Number(thread.id))
  return (
    <div className="group/row">
      <div className="relative">
        <ConversationLink
          thread={confirming ? { ...thread, unread: false } : thread}
          onNavigate={onNavigate}
          // Room for the delete icon, or for "Delete / No" while confirming, so the title truncates before them.
          reserve={confirming ? 'pr-24' : 'pr-9'}
          trailing={
            !confirming && (
              <span className="shrink-0 text-[0.62rem] text-muted-foreground transition-opacity group-focus-within/row:opacity-0 group-hover/row:opacity-0 pointer-coarse:hidden">
                {thread.updated}
              </span>
            )
          }
        />
        {confirming ? (
          <div className="absolute inset-y-0 right-1 flex items-center gap-0.5 rounded-md bg-[var(--phoson-surface-2)] pl-1">
            <button
              type="button"
              onClick={() => void confirm()}
              disabled={deleting}
              aria-label={`Confirm deleting ${thread.title}`}
              className="rounded px-1.5 py-0.5 text-[0.65rem] text-danger transition-colors hover:bg-danger/10"
            >
              {deleting ? <Loader2 className="size-3 animate-spin" /> : 'Delete'}
            </button>
            <button
              type="button"
              onClick={cancel}
              disabled={deleting}
              aria-label="Keep the conversation"
              className="rounded px-1.5 py-0.5 text-[0.65rem] text-muted-foreground transition-colors hover:text-foreground"
            >
              No
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={ask}
            title="Delete conversation"
            aria-label={`Delete ${thread.title}`}
            className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity group-focus-within/row:opacity-80 group-hover/row:opacity-80 hover:text-danger focus-visible:opacity-100 pointer-coarse:opacity-70"
          >
            <Trash2 className="size-3" />
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="px-2.5 pt-0.5 pb-1 text-[0.65rem] leading-snug text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

function NavRow({ to, icon: Icon, label, onNavigate }: { to: string; icon: IconType; label: string; onNavigate?: () => void }) {
  return (
    <NavLink to={to} onClick={onNavigate} className={({ isActive }) => rowClass(isActive)}>
      <Icon className="size-[1.05rem] shrink-0 opacity-80" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </NavLink>
  )
}

/** An icon-only link for the collapsed rail; its label shows as a tooltip. */
function RailLink({ to, icon: Icon, label, end }: { to: string; icon: IconType; label: string; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      title={label}
      aria-label={label}
      className={({ isActive }) =>
        cn(
          'grid size-8 shrink-0 place-items-center rounded-lg transition-colors dashboard-hover hover:text-foreground',
          isActive ? 'bg-[var(--phoson-surface-2)] text-foreground' : 'text-muted-foreground',
        )
      }
    >
      <Icon className="size-[1.05rem]" />
    </NavLink>
  )
}

const WORKSPACE_LINKS: { to: string; icon: IconType; label: string }[] = [
  { to: '/agents', icon: Bot, label: 'Agents' },
  { to: '/tasks', icon: ListChecks, label: 'Tasks' },
  { to: '/channels', icon: Radio, label: 'Channels' },
  { to: '/tools', icon: Wrench, label: 'Tools' },
  { to: '/skills', icon: BookMarked, label: 'Skills' },
  { to: '/integrations', icon: Plug, label: 'Integrations' },
]

function SectionLabel({ children }: { children: ReactNode }) {
  return <div className="px-2.5 pb-1 pt-4 text-[0.7rem] font-medium text-muted-foreground">{children}</div>
}

/* ── Sidebar ─────────────────────────────────────────────────────────────── */

interface AppSidebarProps {
  /** Responsive: on small screens the sidebar is an overlay drawer. */
  mobile?: boolean
  open?: boolean
  onDismiss?: () => void
  /** Desktop: an icon-only rail, as in Phoson-Desktop. */
  collapsed?: boolean
  onToggleCollapse?: () => void
}

export function AppSidebar({ mobile = false, open = false, onDismiss, collapsed = false, onToggleCollapse }: AppSidebarProps) {
  const { user, signOut, avatarUrl } = useSession()
  const { threads } = useThreads()
  const { conversations } = useConversations()
  // Signed in: the real conversations; development preview: the sample threads.
  const items: SidebarItem[] = user
    ? conversations.map(item => ({ id: String(item.id), title: item.title, channel: item.channel ?? 'web', updated: relativeTime(item.updatedAt), deletable: true }))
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
  const rail = collapsed && !mobile

  const settingsButton = (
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
  )

  return (
    <>
      {mobile && open && <div className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px]" onClick={onDismiss} aria-hidden />}

      <aside
        aria-label="Main navigation"
        ref={asideRef}
        aria-hidden={hidden}
        className={cn(
          'app-sidebar dashboard-panel shrink-0 overflow-hidden',
          mobile
            ? cn('fixed inset-y-0 left-0 z-50 w-64 transition-transform duration-200 ease-out', open ? 'translate-x-0' : '-translate-x-full')
            : cn('transition-[width] duration-200 ease-out', rail ? 'w-14' : 'w-64'),
        )}
      >
        <div className="flex h-full w-full flex-col border-r border-[var(--dashboard-border)]">
          {rail ? (
            /* ── Rail: icons only, like a collapsed ChatGPT sidebar ─────────── */
            <div className="flex h-full w-14 flex-col items-center gap-1 py-3">
              <button
                type="button"
                onClick={onToggleCollapse}
                title="Show sidebar"
                aria-label="Show sidebar"
                className="mb-1 grid size-8 place-items-center rounded-lg dashboard-hover"
              >
                <PhosonLogo size={22} showText={false} />
              </button>
              <RailLink to="/chat" end icon={SquarePen} label="New chat" />
              <nav aria-label="Workspace" className="flex flex-col items-center gap-1">
                {WORKSPACE_LINKS.map(link => (
                  <RailLink key={link.to} {...link} />
                ))}
              </nav>
              {/* The conversation list needs room: this opens the full sidebar. */}
              <IconButton icon={MessageSquare} label="Conversations" onClick={onToggleCollapse} />

              <div className="flex-1" />

              <ThemeToggle />
              {settingsButton}
              <div className="mt-1" title={user ? `${user.display_name} · ${user.email}` : 'Preview · not signed in'}>
                {user ? (
                  <UserAvatar name={user.display_name} src={avatarUrl} />
                ) : (
                  <div className="grid size-7 shrink-0 place-items-center rounded-full border border-[var(--dashboard-border)]">
                    <PhosonLogo size={16} showText={false} />
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center gap-1 px-3 pb-1 pt-3">
                <div className="flex min-w-0 flex-1 items-baseline gap-2 pl-1">
                  <span className="text-sm font-semibold tracking-tight">Phoson</span>
                  <span className="truncate text-[0.7rem] text-muted-foreground">Assistant</span>
                </div>
                <IconButton icon={Search} label="Search (coming soon)" disabled />
                {!mobile && onToggleCollapse && <IconButton icon={PanelLeft} label="Hide sidebar" onClick={onToggleCollapse} />}
                {mobile && <IconButton icon={X} label="Close navigation" onClick={onDismiss} />}
              </div>

              <div className="space-y-0.5 px-2 pb-1 pt-1">
                <NavLink to="/chat" end onClick={onNavigate} className={({ isActive }) => cn(rowClass(isActive), 'text-foreground')}>
                  <SquarePen className="size-[1.05rem] shrink-0 opacity-80" />
                  <span className="min-w-0 flex-1 truncate">New chat</span>
                </NavLink>
              </div>

              <nav aria-label="Workspace" className="space-y-0.5 px-2 pb-1">
                {WORKSPACE_LINKS.map(link => (
                  <NavRow key={link.to} {...link} onNavigate={onNavigate} />
                ))}
              </nav>

              <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
                <SectionLabel>Conversations</SectionLabel>
                <nav aria-label="Conversations" className="space-y-0.5">
                  {items.length === 0 && <p className="px-2.5 py-1.5 text-xs text-muted-foreground">No conversations yet.</p>}
                  {items.map(thread =>
                    thread.deletable ? (
                      <DeletableConversation key={thread.id} thread={thread} onNavigate={onNavigate} />
                    ) : (
                      <ConversationLink
                        key={thread.id}
                        thread={thread}
                        onNavigate={onNavigate}
                        trailing={<span className="shrink-0 text-[0.62rem] text-muted-foreground">{thread.updated}</span>}
                      />
                    ),
                  )}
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
                {settingsButton}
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
            </>
          )}
        </div>
      </aside>
    </>
  )
}
