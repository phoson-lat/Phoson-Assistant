import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ProactivitySection } from './ProactivitySection'

const SAVED = { enabled: false, watch: '', suggestions: true, interval_minutes: 30, start_hour: 8, end_hour: 20, daily_budget_usd: 0.5, last_check_at: null, conversation_id: null, telegram: true }

afterEach(() => vi.unstubAllGlobals())

describe('ProactivitySection', () => {
  it('saves what to watch and then checks on demand', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.method === 'PUT' ? { ...SAVED, ...JSON.parse(String(init.body)) } : { ...SAVED, watch: init?.method ? 'Broken builds' : '' }
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><ProactivitySection /></MemoryRouter>)
    fireEvent.change(await screen.findByLabelText('What to watch'), { target: { value: 'Broken builds' } })
    expect(screen.getByRole('button', { name: 'Check now' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText('Saved')).toBeInTheDocument()
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(JSON.parse(String(put?.[1]?.body))).toMatchObject({ watch: 'Broken builds', enabled: false })
    fireEvent.click(screen.getByRole('button', { name: 'Check now' }))
    expect(await screen.findByText(/Checking now/)).toBeInTheDocument()
  })
})
