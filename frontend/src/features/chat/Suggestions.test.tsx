import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SuggestionCards } from './Suggestions'

const add = vi.fn()
vi.mock('@/lib/conversations', () => ({ useConversations: () => ({ add }) }))

const item = (id: number, kind: string) => ({ id, kind, title: `Idea ${id}`, reason: 'Why', request: 'Do it', cron: '' })

function mockServer() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input)
    if (path.endsWith('/dismiss')) return new Response(null, { status: 204 })
    const body = path.endsWith('/accept') ? { conversation_id: 9 } : { items: [item(1, 'action'), item(2, 'automation')], generating: false }
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const show = () => render(
  <MemoryRouter>
    <Routes>
      <Route path="/" element={<SuggestionCards canRun />} />
      <Route path="/chat/:id" element={<p>The new chat</p>} />
      <Route path="/tasks" element={<p>The task form</p>} />
    </Routes>
  </MemoryRouter>,
)

afterEach(() => vi.unstubAllGlobals())

describe('SuggestionCards', () => {
  it('starts an accepted action in its conversation', async () => {
    mockServer()
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Accept' }))
    expect(await screen.findByText('The new chat')).toBeInTheDocument()
    expect(add).toHaveBeenCalledWith(expect.objectContaining({ id: 9, title: 'Idea 1' }))
  })

  it('opens the task form for an automation and removes a dismissed one', async () => {
    const fetchMock = mockServer()
    show()
    fireEvent.click((await screen.findAllByRole('button', { name: 'Dismiss' }))[0])
    await waitFor(() => expect(screen.queryByText('Idea 1')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Review' }))
    expect(await screen.findByText('The task form')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/accept'))).toBe(false)
  })
})
