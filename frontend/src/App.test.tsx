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
    renderApp('/chat/support-faq', <App />, PREVIEW)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Add a section about passkeys' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    const links = within(screen.getByRole('navigation', { name: 'Conversations' })).getAllByRole('link')
    expect(links[0]).toHaveTextContent('Update support FAQ')
  })

  it('does not mark working sections as a preview', () => {
    renderApp('/chat', <App />, PREVIEW)
    expect(screen.queryByText('Preview', { selector: '[data-slot="badge"]' })).not.toBeInTheDocument()
  })

  it('no longer marks channels as a preview once mock sections are hidden', () => {
    renderApp('/channels', <App />, PREVIEW)
    expect(screen.queryByText('Preview', { selector: '[data-slot="badge"]' })).not.toBeInTheDocument()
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

  describe('collapsible sidebar', () => {
    const sidebar = () => screen.getByRole('complementary', { name: 'Main navigation' })

    it('collapses to an icon rail and remembers it, like Phoson-Desktop', () => {
      const { unmount } = renderApp('/chat', <App />, PREVIEW)
      fireEvent.click(within(sidebar()).getByRole('button', { name: 'Hide sidebar' }))
      expect(within(sidebar()).queryByRole('navigation', { name: 'Conversations' })).not.toBeInTheDocument()
      expect(within(sidebar()).getByRole('button', { name: 'Show sidebar' })).toBeInTheDocument()
      expect(localStorage.getItem('phoson.nav')).toBe('collapsed')
      unmount()

      // Still collapsed after a reload.
      renderApp('/chat', <App />, PREVIEW)
      expect(within(sidebar()).getByRole('button', { name: 'Show sidebar' })).toBeInTheDocument()
    })

    it('keeps navigation usable from the rail', () => {
      localStorage.setItem('phoson.nav', 'collapsed')
      renderApp('/chat', <App />, PREVIEW)
      fireEvent.click(within(sidebar()).getByRole('link', { name: 'Tasks' }))
      expect(screen.getByRole('heading', { name: 'Tasks', level: 1 })).toBeInTheDocument()
      expect(within(sidebar()).getByRole('link', { name: 'Tasks' })).toHaveAttribute('aria-current', 'page')
    })

    it('opens the full sidebar to reach conversations', () => {
      localStorage.setItem('phoson.nav', 'collapsed')
      renderApp('/chat', <App />, PREVIEW)
      fireEvent.click(within(sidebar()).getByRole('button', { name: 'Conversations' }))
      expect(within(sidebar()).getByRole('navigation', { name: 'Conversations' })).toBeInTheDocument()
      expect(localStorage.getItem('phoson.nav')).toBe('open')
    })
  })
})
