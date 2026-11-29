import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { ThemeProvider } from 'next-themes'

import App from './App'
import { SessionProvider } from './lib/session'
import './styles/globals.css'
import './styles/app.css'
import './styles/theme.css'

// Same theme setup as Phoson-Desktop: class-based, dark by default.
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <BrowserRouter>
        <SessionProvider>
          <App />
        </SessionProvider>
      </BrowserRouter>
    </ThemeProvider>
  </React.StrictMode>,
)
