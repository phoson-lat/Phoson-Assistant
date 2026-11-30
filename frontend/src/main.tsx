import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router'
import { ThemeProvider } from 'next-themes'

import App from './App'
import { SessionProvider } from './lib/session'
import './styles/globals.css'
import './styles/app.css'
import './styles/theme.css'

// Same theme setup as Phoson-Desktop: class-based, dark by default.
// next-themes injects an inline script meant for server rendering; in this client-only app
// index.html applies the theme before first paint instead, so the injected copy is marked
// inert (React 19 warns about executable scripts rendered by components).
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange scriptProps={{ type: 'application/json' }}>
      <BrowserRouter>
        <SessionProvider>
          <App />
        </SessionProvider>
      </BrowserRouter>
    </ThemeProvider>
  </React.StrictMode>,
)
