import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { PREVIEW, renderAt } from '@/test/render'
import ChatPage from './ChatPage'

describe('ChatPage (development preview)', () => {
  it('starts a new local conversation from a suggestion and labels the preview reply', () => {
    renderAt('/chat', '/chat/:threadId?', <ChatPage />, PREVIEW)
    expect(screen.getByRole('heading', { name: 'What should your agents work on?' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Draft a weekly status update' }))
    expect(screen.getByRole('heading', { name: 'Draft a weekly status update' })).toBeInTheDocument()
    // The reply shows in the conversation and as the thread-list preview.
    expect(screen.getAllByText(/no agent received your message/i).length).toBeGreaterThan(0)
  })

  it('shows tool calls and lets people decide on an approval without sending anything', () => {
    renderAt('/chat/pr-review', '/chat/:threadId?', <ChatPage />, PREVIEW)
    expect(screen.getByRole('heading', { name: 'Review open pull requests' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /3 tools used/ }))
    expect(screen.getByRole('button', { name: /pytest tests\/test_scheduler\.py/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(screen.getByRole('status')).toHaveTextContent(/nothing was sent/i)
  })

  it('appends a sent message to the open thread', () => {
    renderAt('/chat/support-faq', '/chat/:threadId?', <ChatPage />, PREVIEW)
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Also add a section about passkeys' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    expect(screen.getByText('Also add a section about passkeys')).toBeInTheDocument()
    expect(screen.getByLabelText('Message')).toHaveValue('')
  })

  it('only reads a Telegram thread', () => {
    renderAt('/chat/daily-brief', '/chat/:threadId?', <ChatPage />, PREVIEW)
    expect(screen.getByText(/Reply in Telegram/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument()
  })
})
