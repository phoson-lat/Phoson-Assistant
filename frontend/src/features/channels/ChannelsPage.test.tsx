import { fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderAt, PREVIEW } from '@/test/render'
import ChannelsPage from './ChannelsPage'

describe('ChannelsPage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows web and Telegram channels with delivery preferences', () => {
    renderAt('/channels', '/channels', <ChannelsPage />, PREVIEW)
    expect(screen.getByRole('heading', { name: 'Telegram' })).toBeInTheDocument()
    const proactive = screen.getByRole('switch', { name: 'Proactive messages' })
    expect(proactive).toBeChecked()
    fireEvent.click(proactive)
    expect(proactive).not.toBeChecked()
    expect(screen.getByText('WhatsApp')).toBeInTheDocument()
  })

  it('adds a real channel with an encrypted secret when signed in', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input)}`
      if (key === 'GET /api/users/me/channels/catalog') return Response.json([{ id: 'telegram', name: 'Telegram', description: 'Bot conversations.' }])
      if (key === 'GET /api/users/me/channels') return Response.json([])
      if (key === 'POST /api/users/me/channels') {
        const body = JSON.parse(String(init?.body))
        return Response.json(
          { id: 3, kind: body.kind, name: body.name, enabled: true, has_secret: true, status: 'configured', config: {}, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
          { status: 201 },
        )
      }
      throw new Error(`Unexpected request: ${key}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/channels', '/channels', <ChannelsPage />)
    fireEvent.change(await screen.findByLabelText('Bot token / secret'), { target: { value: 'bot-token' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add channel' }))
    expect(await screen.findByText('Channel saved.')).toBeInTheDocument()
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ kind: 'telegram', secret: { token: 'bot-token' } })
  })
})
