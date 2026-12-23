import { useCallback, useEffect, type ComponentType } from 'react'
import { Navigate, useParams, useSearchParams } from 'react-router'
import { AudioLines, Bell, ChartColumn, Cpu, Database, Info, KeyRound, Palette, ShieldCheck, Sparkles, User } from 'lucide-react'

import { Notice, StatusBadge, useNotice } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'
import { AccountSection } from './AccountSection'
import { SignInRequired } from './controls'
import { NotificationsSection } from './NotificationsSection'
import { usePreferences } from './preferences'
import { ModelsSection } from './ModelsSection'
import { ProactivitySection } from './ProactivitySection'
import { AboutSection } from './AboutSection'
import { AppearanceSection, AutonomySection, DataSection } from './PreviewSections'
import { SecuritySection } from './SecuritySection'
import { UsageSection } from './UsageSection'
import { VoiceSection } from './VoiceSection'

/*
 * Settings live in a modal with a section list, like Phoson-Desktop's settings-dialog.tsx.
 * The open section is kept in the URL (`?settings=<section>`) over whatever screen is
 * behind it, so links can open a section and the browser's Back button closes it.
 */

export type SectionId = 'account' | 'security' | 'notifications' | 'proactivity' | 'voice' | 'appearance' | 'models' | 'usage' | 'autonomy' | 'data' | 'about'

const SECTIONS: { id: SectionId; label: string; icon: ComponentType<{ className?: string }>; preview?: boolean }[] = [
  { id: 'account', label: 'Account', icon: User },
  { id: 'security', label: 'Security', icon: KeyRound },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'proactivity', label: 'Proactivity', icon: Sparkles },
  { id: 'voice', label: 'Voice', icon: AudioLines },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'models', label: 'Models', icon: Cpu },
  { id: 'usage', label: 'Usage', icon: ChartColumn },
  { id: 'autonomy', label: 'Autonomy & safety', icon: ShieldCheck, preview: true },
  { id: 'data', label: 'Data', icon: Database, preview: true },
  { id: 'about', label: 'About', icon: Info },
]

// Sections saved by the server need a signed-in user.
const ACCOUNT_SECTIONS: SectionId[] = ['account', 'security', 'notifications', 'proactivity', 'voice', 'models', 'usage']
// Preview sections keep a save that only explains nothing is stored yet.
const PREVIEW_SAVES: SectionId[] = ['autonomy']

const PARAM = 'settings'

const toSection = (value: string | null): SectionId | null => {
  if (value === null) return null
  // `profile` is the section's former name.
  if (value === 'profile') return 'account'
  return SECTIONS.some(item => item.id === value) ? (value as SectionId) : 'account'
}

/** Opens, switches and closes the settings modal through the URL. */
export function useSettingsDialog() {
  const [params, setParams] = useSearchParams()
  const section = toSection(params.get(PARAM))

  const open = useCallback(
    (next: SectionId = 'account') =>
      setParams(
        current => {
          const updated = new URLSearchParams(current)
          updated.set(PARAM, next)
          return updated
        },
        // Switching sections should not fill the history; opening adds one entry so Back closes it.
        { replace: section !== null },
      ),
    [section, setParams],
  )

  const close = useCallback(
    () =>
      setParams(current => {
        const updated = new URLSearchParams(current)
        updated.delete(PARAM)
        return updated
      }),
    [setParams],
  )

  return { section, open, close }
}

/** Old `/settings/:section` links open the modal over the chat. */
export function SettingsRedirect() {
  const { section } = useParams()
  return <Navigate to={`/chat?${PARAM}=${toSection(section ?? 'account')}`} replace />
}

export function SettingsDialog() {
  const { section, open, close } = useSettingsDialog()
  const { user } = useSession()
  const { notice, setNotice, clear } = useNotice()
  // Shared by Account (language, time zone) and Notifications; loaded once while the modal is open.
  const prefs = usePreferences(Boolean(user) && section !== null)

  // Clear preview notices when switching sections.
  useEffect(() => clear(), [section]) // eslint-disable-line react-hooks/exhaustive-deps

  const current = section ?? 'account'
  const meta = SECTIONS.find(item => item.id === current)!

  return (
    <Dialog open={section !== null} onOpenChange={value => !value && close()}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] max-w-3xl flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
        // Start keyboard focus on the open section rather than the first one in the list.
        onOpenAutoFocus={event => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement).querySelector<HTMLElement>('nav [aria-current="page"]')?.focus()
        }}
      >
        <DialogHeader className="px-5 py-4 text-left">
          <DialogTitle className="text-base">Settings</DialogTitle>
          <DialogDescription className="text-xs">Your account and how Phoson works for you on this instance.</DialogDescription>
        </DialogHeader>
        <div className="h-px bg-[var(--dashboard-border)]" />

        <div className="flex h-[min(72vh,600px)] min-h-0 min-w-0 flex-col sm:flex-row">
          {/* ── Section list: a row on phones, a column from `sm` up ───────── */}
          <nav
            aria-label="Settings sections"
            className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-[var(--dashboard-border)] p-2 sm:w-52 sm:flex-col sm:overflow-x-visible sm:overflow-y-auto sm:border-r sm:border-b-0"
          >
            {SECTIONS.map(({ id, label, icon: Icon, preview }) => {
              const active = id === current
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => open(id)}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'flex shrink-0 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[0.8125rem] transition-colors sm:w-full',
                    active ? 'bg-[var(--phoson-surface-2)] text-foreground' : 'text-muted-foreground dashboard-hover hover:text-foreground',
                  )}
                >
                  <Icon className={cn('size-4 shrink-0', active ? 'text-violet' : 'opacity-70')} />
                  <span className="truncate">{label}</span>
                  {preview && <span className="ml-auto hidden size-1.5 shrink-0 rounded-full bg-warning/70 sm:block" aria-hidden title="Preview" />}
                </button>
              )
            })}
          </nav>

          {/* ── Section content ─────────────────────────────────────────────── */}
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
            <div key={current} className="phoson-step-in p-5">
              {meta.preview && (
                <div className="mb-4 flex items-center gap-2 text-[0.68rem] text-muted-foreground">
                  <StatusBadge tone="muted">Preview</StatusBadge>
                  Not connected to the server yet; changes are not saved.
                </div>
              )}

              {ACCOUNT_SECTIONS.includes(current) && !user ? (
                <SignInRequired />
              ) : (
                <>
                  {current === 'account' && user && <AccountSection user={user} prefs={prefs} />}
                  {current === 'security' && user && <SecuritySection user={user} />}
                  {current === 'notifications' && <NotificationsSection prefs={prefs} />}
                  {current === 'proactivity' && <ProactivitySection />}
                  {current === 'voice' && <VoiceSection />}
                  {current === 'models' && <ModelsSection />}
                  {current === 'usage' && <UsageSection />}
                </>
              )}
              {current === 'appearance' && <AppearanceSection />}
              {current === 'autonomy' && <AutonomySection />}
              {current === 'data' && <DataSection onAction={setNotice} />}
              {current === 'about' && <AboutSection canUpdate={Boolean(user?.is_admin)} />}

              {PREVIEW_SAVES.includes(current) && (
                <div className="mt-6 flex justify-end border-t border-[var(--phoson-hairline)] pt-4">
                  <Button size="sm" onClick={() => setNotice('This section is a preview and was not saved.')}>
                    Save changes
                  </Button>
                </div>
              )}
              <Notice message={notice} onDismiss={clear} className="mt-4" />
            </div>
          </div>
        </div>

        <div className="h-px bg-[var(--dashboard-border)]" />
        <div className="flex items-center gap-2 px-5 py-3">
          <span className="min-w-0 flex-1 truncate text-[0.68rem] text-muted-foreground">{user ? `Signed in as ${user.email}` : 'Development preview'}</span>
          <Button variant="ghost" size="sm" onClick={close}>
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
