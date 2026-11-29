import { render } from '@testing-library/react'
import { ThemeProvider } from 'next-themes'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { ThreadsProvider } from '@/lib/threads'

/** Render an element at a route, with the same providers as main.tsx. */
export function renderAt(path: string, routePattern: string, element: ReactElement) {
  return render(
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ThreadsProvider>
          <Routes>
            <Route path={routePattern} element={element} />
            <Route path="*" element={<p>Redirected</p>} />
          </Routes>
        </ThreadsProvider>
      </MemoryRouter>
    </ThemeProvider>,
  )
}

/** Render the whole app (sidebar + routes) at a path. */
export function renderApp(path: string, app: ReactElement) {
  return render(
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        {app}
      </MemoryRouter>
    </ThemeProvider>,
  )
}
