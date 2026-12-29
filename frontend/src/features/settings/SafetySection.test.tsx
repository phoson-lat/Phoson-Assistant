import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SafetySection } from './SafetySection'

const SAVED = { paused: false, monthly_limit_usd: null, spent_usd: 3.5, unpriced: false }

afterEach(() => vi.unstubAllGlobals())

describe('SafetySection', () => {
  it('pauses at once and saves the limit on request', async () => {
    let state: object = SAVED
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PATCH') state = { ...state, ...JSON.parse(String(init.body)) }
      return new Response(JSON.stringify(state), { headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><SafetySection /></MemoryRouter>)
    expect(await screen.findByText(/\$3\.50 spent this month/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('switch', { name: 'Pause all agents' }))
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Pause all agents' })).toBeChecked())
    fireEvent.change(screen.getByLabelText('Limit (USD)'), { target: { value: '20' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Saved')).toBeInTheDocument()
    const sent = fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(String(init?.body)))
    expect(sent).toEqual([{ paused: true }, { monthly_limit_usd: 20 }])
  })

  it('warns when commands run on the server itself', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...SAVED, commands: 'host' }), { headers: { 'Content-Type': 'application/json' } })))
    render(<MemoryRouter><SafetySection /></MemoryRouter>)
    expect(await screen.findByRole('note')).toHaveTextContent('directly on this server')
  })
})
