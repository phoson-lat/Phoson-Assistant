import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { BrowserLive, browserSteps } from './BrowserLive'
import type { ReplyPart } from './reply-parts'

afterEach(() => vi.unstubAllGlobals())

const tool = (name: string, status: 'running' | 'completed'): ReplyPart => ({ kind: 'tool', tool: { callId: name + status, tool: name, status } })

describe('BrowserLive', () => {
  it('counts only finished browser steps', () => {
    expect(browserSteps([tool('browser', 'completed'), tool('browser_interact', 'running'), tool('bash', 'completed')])).toBe(1)
  })

  it('shows the page after a step and can be closed', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ url: 'https://a.example/', title: 'A page', frames: ['AAAA'] }),
      { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const { rerender } = render(<BrowserLive conversationId={3} steps={0} />)
    expect(fetchMock).not.toHaveBeenCalled()
    rerender(<BrowserLive conversationId={3} steps={1} />)
    expect(await screen.findByRole('img')).toHaveAttribute('src', 'data:image/jpeg;base64,AAAA')
    // The reply ending keeps the last view.
    rerender(<BrowserLive conversationId={3} steps={0} />)
    fireEvent.click(screen.getByRole('button', { name: 'Close the browser view' }))
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
  })
})
