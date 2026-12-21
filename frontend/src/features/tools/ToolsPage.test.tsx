import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderAt } from '@/test/render'
import ToolsPage from './ToolsPage'

const tool = (name: string, label: string, group: string, policy = 'allow', locked = false) => ({
  name, label, description: `${label}.`, group, policy, default: locked ? 'ask' : 'allow', locked,
})

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function mockTools(putReply: () => Response) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`
    if (key === 'GET /api/tools') {
      return json([tool('sandbox_exec', 'Run commands', 'Sandbox'), tool('update_memory', 'Update memory', 'Memory'), tool('submit_review', 'Submit reviews', 'GitHub', 'ask', true)])
    }
    if (key === 'PUT /api/tools/sandbox_exec/policy') return putReply()
    throw new Error(`Unexpected request: ${key}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

describe('ToolsPage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('saves a tool policy', async () => {
    const fetchMock = mockTools(() => json(tool('sandbox_exec', 'Run commands', 'Sandbox', 'ask')))
    renderAt('/tools', '/tools', <ToolsPage />)
    const group = await screen.findByRole('radiogroup', { name: 'Policy for Run commands' })
    fireEvent.click(within(group).getByRole('radio', { name: 'Ask' }))
    expect(await screen.findByText(/Run commands: Ask/)).toBeInTheDocument()
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(JSON.parse(put![1]!.body as string)).toEqual({ policy: 'ask' })
    expect(within(group).getByRole('radio', { name: 'Ask' })).toHaveAttribute('aria-checked', 'true')
  })

  it('restores the policy when saving fails, and keeps locked tools on Ask', async () => {
    mockTools(() => json({ detail: 'Nope' }, 500))
    renderAt('/tools', '/tools', <ToolsPage />)
    const group = await screen.findByRole('radiogroup', { name: 'Policy for Run commands' })
    fireEvent.click(within(group).getByRole('radio', { name: 'Deny' }))
    expect(await screen.findByText(/Could not save/)).toBeInTheDocument()
    await waitFor(() => expect(within(group).getByRole('radio', { name: 'Allow' })).toHaveAttribute('aria-checked', 'true'))
    expect(screen.queryByRole('radiogroup', { name: 'Policy for Submit reviews' })).not.toBeInTheDocument()
    expect(screen.getByText('Always asks')).toBeInTheDocument()
  })

  it('takes one change at a time for each tool', async () => {
    let answer = () => {}
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json([tool('bash', 'Run commands', 'Sandbox'), tool('update_memory', 'Update memory', 'Memory')])
      await new Promise<void>(resolve => (answer = resolve))
      return json(tool('bash', 'Run commands', 'Sandbox', 'ask'))
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/tools', '/tools', <ToolsPage />)
    const group = await screen.findByRole('radiogroup', { name: 'Policy for Run commands' })
    fireEvent.click(within(group).getByRole('radio', { name: 'Ask' }))
    expect(within(group).getByRole('radio', { name: 'Deny' })).toBeDisabled()
    expect(within(screen.getByRole('radiogroup', { name: 'Policy for Update memory' })).getByRole('radio', { name: 'Deny' })).toBeEnabled()
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(true))
    answer()
    await waitFor(() => expect(within(group).getByRole('radio', { name: 'Deny' })).toBeEnabled())
  })
})
