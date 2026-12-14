import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderAt } from '@/test/render'
import ChannelsPage from './ChannelsPage'

describe('ChannelsPage', () => {
  it('shows web and Telegram channels with delivery preferences', () => {
    renderAt('/channels', '/channels', <ChannelsPage />)
    expect(screen.getByRole('heading', { name: 'Telegram' })).toBeInTheDocument()
    const proactive = screen.getByRole('switch', { name: 'Proactive messages' })
    expect(proactive).toBeChecked()
    fireEvent.click(proactive)
    expect(proactive).not.toBeChecked()
    expect(screen.getByText('WhatsApp')).toBeInTheDocument()
  })
})
