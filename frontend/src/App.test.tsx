import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import App from './App'
import { renderApp } from '@/test/render'

describe('App shell', () => {
  it('lists conversations in the single sidebar and marks one read when opened', () => {
    renderApp('/chat', <App />)
    const list = screen.getByRole('navigation', { name: 'Conversations' })
    const brief = within(list).getByRole('link', { name: /Morning brief/ })
    expect(within(brief).getByLabelText('Unread')).toBeInTheDocument()
    fireEvent.click(brief)
    expect(screen.getByRole('heading', { name: 'Morning brief' })).toBeInTheDocument()
    expect(within(brief).queryByLabelText('Unread')).not.toBeInTheDocument()
  })

  it('moves a conversation to the top of the sidebar after sending a message', () => {
    renderApp('/chat/launch-copy', <App />)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Make option 2 shorter' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    const links = within(screen.getByRole('navigation', { name: 'Conversations' })).getAllByRole('link')
    expect(links[0]).toHaveTextContent('Launch announcement copy')
  })

  it('redirects unknown paths to chat', () => {
    renderApp('/nowhere', <App />)
    expect(screen.getByRole('heading', { name: 'What should your agents work on?' })).toBeInTheDocument()
  })
})
