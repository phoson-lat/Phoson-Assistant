import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import App from './App'
import { PREVIEW, renderApp } from '@/test/render'

describe('App shell', () => {
  it('lists conversations in the single sidebar and marks one read when opened', () => {
    renderApp('/chat', <App />, PREVIEW)
    const list = screen.getByRole('navigation', { name: 'Conversations' })
    const brief = within(list).getByRole('link', { name: /Morning brief/ })
    expect(within(brief).getByLabelText('Unread')).toBeInTheDocument()
    fireEvent.click(brief)
    expect(screen.getByRole('heading', { name: 'Morning brief' })).toBeInTheDocument()
    expect(within(brief).queryByLabelText('Unread')).not.toBeInTheDocument()
  })

  it('moves a conversation to the top of the sidebar after sending a message', () => {
    renderApp('/chat/launch-copy', <App />, PREVIEW)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Make option 2 shorter' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    const links = within(screen.getByRole('navigation', { name: 'Conversations' })).getAllByRole('link')
    expect(links[0]).toHaveTextContent('Launch announcement copy')
  })

  it('redirects unknown paths to chat', () => {
    renderApp('/nowhere', <App />, PREVIEW)
    expect(screen.getByRole('heading', { name: 'What should your agents work on?' })).toBeInTheDocument()
  })

  it('opens settings as a modal over the current screen', () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ language: 'en', timezone: 'UTC', notifications: { enabled: true, quiet_hours: null } }), { status: 200 })))
    renderApp('/tasks', <App />)
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    expect(within(dialog).getByRole('button', { name: 'Account' })).toHaveAttribute('aria-current', 'page')
    // The screen behind stays mounted.
    expect(screen.getByRole('heading', { name: 'Tasks', level: 1, hidden: true })).toBeInTheDocument()
    vi.unstubAllGlobals()
  })
})
