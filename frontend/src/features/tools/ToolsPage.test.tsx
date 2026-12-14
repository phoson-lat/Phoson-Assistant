import { fireEvent, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderAt, PREVIEW } from '@/test/render'
import ToolsPage from './ToolsPage'

describe('ToolsPage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('changes a tool policy for the session and says it is not saved', () => {
    renderAt('/tools', '/tools', <ToolsPage />, PREVIEW)
    const group = screen.getByRole('radiogroup', { name: 'Policy for Web search' })
    fireEvent.click(within(group).getByRole('radio', { name: 'Deny' }))
    expect(within(group).getByRole('radio', { name: 'Deny' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('status')).toHaveTextContent(/not saved/)
  })

  it('keeps locked tools on approval and supports search', () => {
    renderAt('/tools', '/tools', <ToolsPage />, PREVIEW)
    expect(screen.queryByRole('radiogroup', { name: 'Policy for Make purchases' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search tools' }), { target: { value: 'github' } })
    expect(screen.getByText('Merge pull requests')).toBeInTheDocument()
    expect(screen.queryByText('Web search')).not.toBeInTheDocument()
  })

  it('loads and saves real policies when signed in', async () => {
    const tool = { id: 'search', name: 'Web search', description: 'Search public information on the web.', group: 'Web', policy: 'allow' }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input)}`
      if (key === 'GET /api/users/me/tools') return Response.json([tool])
      if (key === 'PATCH /api/users/me/tools/search') return Response.json({ ...tool, policy: JSON.parse(String(init?.body)).policy })
      throw new Error(`Unexpected request: ${key}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/tools', '/tools', <ToolsPage />)
    const group = await screen.findByRole('radiogroup', { name: 'Policy for Web search' })
    fireEvent.click(within(group).getByRole('radio', { name: 'Deny' }))
    expect(await screen.findByText('Policy saved.')).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input, init]) => String(input).includes('/tools/search') && init?.method === 'PATCH')).toBe(true)
  })
})
