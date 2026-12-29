import { useEffect, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router'
import { Menu } from 'lucide-react'

import { AppSidebar } from '@/components/app-sidebar'
import { PageHeaderProvider, usePageHeaderSlots } from '@/components/page-header'
import { FileViewerPanel, FileViewerProvider } from '@/features/files/file-viewer'
import { Button } from '@/components/ui/button'
import { UpdateBanner } from '@/components/UpdateBanner'
import { Gate } from '@/features/auth/gate'
import LoginPage from '@/features/auth/LoginPage'
import ChannelsPage from '@/features/channels/ChannelsPage'
import ChatPage from '@/features/chat/ChatPage'
import IntegrationsPage from '@/features/integrations/IntegrationsPage'
import OnboardingPage from '@/features/onboarding/OnboardingPage'
import { useDeviceTimeZone } from '@/features/settings/device-time-zone'
import { SettingsDialog, SettingsRedirect } from '@/features/settings/SettingsDialog'
import AgentsPage from '@/features/agents/AgentsPage'
import TasksPage from '@/features/tasks/TasksPage'
import SkillsPage from '@/features/skills/SkillsPage'
import { AgentModelProvider } from '@/lib/agent-model'
import { ConversationsProvider } from '@/lib/conversations'
import { ThreadsProvider } from '@/lib/threads'
import ToolsPage from '@/features/tools/ToolsPage'

const MOBILE_QUERY = '(max-width: 767px)'

const SECTION_TITLES: Record<string, string> = {
  chat: 'Chat',
  agents: 'Agents',
  tasks: 'Tasks',
  channels: 'Channels',
  tools: 'Tools',
  skills: 'Skills',
  integrations: 'Integrations',
}

function useIsMobile() {
  const [mobile, setMobile] = useState(() => window.matchMedia?.(MOBILE_QUERY).matches ?? false)
  useEffect(() => {
    const media = window.matchMedia?.(MOBILE_QUERY)
    if (!media) return
    const onChange = () => setMobile(media.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])
  return mobile
}

// Same key and values as Phoson-Desktop, so the preference reads the same in both apps.
const NAV_KEY = 'phoson.nav'

/** Whether the desktop sidebar is collapsed to its rail, remembered in this browser. */
function useCollapsedNav() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(NAV_KEY) === 'collapsed'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(NAV_KEY, collapsed ? 'collapsed' : 'open')
    } catch {
      // Storage unavailable: the choice lasts for this page load.
    }
  }, [collapsed])
  return [collapsed, setCollapsed] as const
}

/** Sections still showing sample data; the rest work against the server. */
const PREVIEW_SECTIONS = new Set<string>()

function Layout() {
  useDeviceTimeZone()
  const mobile = useIsMobile()
  const [navOpen, setNavOpen] = useState(false)
  const [collapsed, setCollapsed] = useCollapsedNav()
  const { pathname } = useLocation()
  const { slots, titleRef, actionsRef } = usePageHeaderSlots()

  useEffect(() => setNavOpen(false), [pathname, mobile])

  return (
    <PageHeaderProvider slots={slots}>
      <FileViewerProvider resetKey={pathname}>
        <div className="flex h-full min-h-0 bg-background">
          <AppSidebar mobile={mobile} open={navOpen} onDismiss={() => setNavOpen(false)} collapsed={collapsed} onToggleCollapse={() => setCollapsed(value => !value)} />
          <main className="flex min-w-0 flex-1 flex-col">
            <header className="flex items-center gap-2 border-b border-[var(--dashboard-border)] px-3 py-2.5 sm:gap-3 sm:px-4">
              {mobile && (
                <Button variant="ghost" size="icon" className="size-7 shrink-0" onClick={() => setNavOpen(true)} aria-label="Open navigation">
                  <Menu className="size-4" />
                </Button>
              )}
              <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center text-xs text-muted-foreground">
                <span className="shrink-0">Assistant</span>
                <span className="mx-2 shrink-0 opacity-40">/</span>
                <span className="shrink-0 text-foreground [&:has(+_:not(:empty))]:text-muted-foreground">{SECTION_TITLES[pathname.split('/')[1]] ?? 'Chat'}</span>
                {/* A page's own title, e.g. the open conversation. */}
                <span ref={titleRef} className="flex min-w-0 items-center before:mx-2 before:shrink-0 before:opacity-40 before:content-['/'] empty:hidden" />
              </nav>
              <div ref={actionsRef} className="flex shrink-0 items-center gap-1 empty:hidden" />
              {PREVIEW_SECTIONS.has(pathname.split('/')[1]) && (
                <span data-slot="badge" className="inline-flex items-center gap-1.5 py-0.5 text-[0.7rem]" title="This page is a design preview: it shows sample data and does not save changes.">
                  <span className="size-1.5 rounded-full bg-warning" />
                  Preview
                </span>
              )}
            </header>
            <UpdateBanner />
            <div className="min-h-0 flex-1 overflow-y-auto">
              <Routes>
                <Route path="/chat" element={<ChatPage />} />
                <Route path="/chat/:threadId" element={<ChatPage />} />
                <Route path="/agents" element={<AgentsPage />} />
                <Route path="/tasks" element={<TasksPage />} />
                <Route path="/channels" element={<ChannelsPage />} />
                <Route path="/tools" element={<ToolsPage />} />
                <Route path="/skills" element={<SkillsPage />} />
                <Route path="/integrations/*" element={<IntegrationsPage />} />
                <Route path="/settings" element={<SettingsRedirect />} />
                <Route path="/settings/:section" element={<SettingsRedirect />} />
                <Route path="*" element={<Navigate to="/chat" replace />} />
              </Routes>
            </div>
          </main>
          <FileViewerPanel />
          {/* Opens over any screen when the URL has ?settings=<section>. */}
          <SettingsDialog />
        </div>
      </FileViewerProvider>
    </PageHeaderProvider>
  )
}

// Every screen waits for the setup/session check, then goes to onboarding, sign-in or the app.
export default function App() {
  return (
    <Routes>
      <Route
        path="/onboarding"
        element={
          <Gate area="onboarding">
            <OnboardingPage />
          </Gate>
        }
      />
      <Route
        path="/login"
        element={
          <Gate area="login">
            <LoginPage />
          </Gate>
        }
      />
      <Route
        path="*"
        element={
          <Gate area="app">
            <AgentModelProvider>
              <ConversationsProvider>
                <ThreadsProvider>
                  <Layout />
                </ThreadsProvider>
              </ConversationsProvider>
            </AgentModelProvider>
          </Gate>
        }
      />
    </Routes>
  )
}
