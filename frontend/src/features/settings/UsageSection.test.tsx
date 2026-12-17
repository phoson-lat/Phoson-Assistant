import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { UsageSection } from './UsageSection'

const totals = (tokens: number, cost: number, unpriced = 0) => ({
  calls: 3, input_tokens: tokens - 100, output_tokens: 100, cache_read_tokens: 0, cache_write_tokens: 0, tokens, cost_usd: cost, unpriced_calls: unpriced,
})

const summary = (days: number) => ({
  days,
  since: '2026-12-09T06:00:00Z',
  timezone: 'America/Mexico_City',
  runs: 2,
  totals: totals(15_000, 0.42),
  agents: [
    { agent_id: 1, name: 'Phoson', runs: 1, ...totals(12_000, 0.4) },
    { agent_id: null, name: null, runs: 1, ...totals(3000, 0.02) },
  ],
  models: [
    { provider: 'anthropic', model: 'claude-sonnet-4-6', billing: 'api', ...totals(12_000, 0.4) },
    { provider: 'chatgpt', model: 'gpt-5', billing: 'subscription', ...totals(3000, 0) },
  ],
  daily: [{ date: '2026-12-15', tokens: 15_000, cost_usd: 0.42 }],
})

const runs = [{
  worker_task_id: 9, conversation_id: 4, title: 'Telegram · hola', agent_id: 1, agent_name: 'Phoson', task_id: null, task_title: null,
  model: 'claude-sonnet-4-6', billing: 'api', started_at: '2026-12-15T18:00:00Z', ...totals(12_000, 0.4),
}]

function mockServer() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    const body = url.startsWith('/api/usage/runs') ? runs : summary(Number(new URL(url, 'http://x').searchParams.get('days')))
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('UsageSection', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows spend totals, per agent, per model and recent runs', async () => {
    mockServer()
    render(<MemoryRouter><UsageSection /></MemoryRouter>)
    const cost = (await screen.findByText('Estimated cost', { selector: 'p' })).parentElement!
    expect(within(cost).getByText('$0.42')).toBeInTheDocument()
    expect(within(screen.getByText('Tokens', { selector: 'p' }).parentElement!).getByText('15k')).toBeInTheDocument()
    const agents = screen.getByRole('region', { name: 'By agent' })
    expect(within(agents).getByText('Phoson')).toBeInTheDocument()
    expect(within(agents).getByText('Deleted agent')).toBeInTheDocument()
    const models = within(screen.getByRole('region', { name: 'By model' })).getByRole('table')
    expect(within(models).getByText('Subscription', { selector: 'td:last-child' })).toBeInTheDocument()
    expect(within(models).getByText('Pay per token')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Estimated cost per day' })).toBeInTheDocument()
    expect(await screen.findByText('Telegram · hola')).toBeInTheDocument()
  })

  it('reloads for another period', async () => {
    const fetchMock = mockServer()
    render(<MemoryRouter><UsageSection /></MemoryRouter>)
    await screen.findByText('Estimated cost', { selector: 'p' })
    fireEvent.click(screen.getByRole('radio', { name: '7 days' }))
    expect(fetchMock).toHaveBeenCalledWith('/api/usage?days=7', expect.anything())
  })
})
