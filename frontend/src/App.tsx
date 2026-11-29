import { useEffect, useState } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Menu } from 'lucide-react'

import { AppSidebar } from '@/components/app-sidebar'
import { Button } from '@/components/ui/button'
import AgentsPage from '@/features/agents/AgentsPage'
import OnboardingPage from '@/features/onboarding/OnboardingPage'

const MOBILE_QUERY = '(max-width: 767px)'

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

function Layout() {
  const mobile = useIsMobile()
  const [navOpen, setNavOpen] = useState(false)
  const { pathname } = useLocation()

  useEffect(() => setNavOpen(false), [pathname, mobile])

  return (
    <div className="flex h-full min-h-0 bg-background">
      <AppSidebar mobile={mobile} open={navOpen} onDismiss={() => setNavOpen(false)} />
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-[var(--dashboard-border)] px-3 py-2.5 sm:gap-3 sm:px-4">
          {mobile && (
            <Button variant="ghost" size="icon" className="size-7 shrink-0" onClick={() => setNavOpen(true)} aria-label="Open navigation">
              <Menu className="size-4" />
            </Button>
          )}
          <div className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            Assistant
            <span className="mx-2 opacity-40">/</span>
            <span className="text-foreground">Agents</span>
          </div>
          <span data-slot="badge" className="inline-flex items-center gap-1.5 py-0.5 text-[0.7rem]">
            <span className="size-1.5 rounded-full bg-warning" />
            Preview
          </span>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Routes>
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="*" element={<Navigate to="/agents" replace />} />
          </Routes>
        </div>
      </main>
    </div>
  )
}

export default function App() {
  return (
    <Routes>
      <Route path="/onboarding" element={<OnboardingPage />} />
      <Route path="*" element={<Layout />} />
    </Routes>
  )
}
