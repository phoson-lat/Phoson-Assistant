import { fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderAt, PREVIEW } from '@/test/render'
import IntegrationsPage from './IntegrationsPage'

describe('IntegrationsPage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('separates connected services from the catalog and filters the catalog', () => {
    renderAt('/integrations', '/integrations', <IntegrationsPage />, PREVIEW)
    expect(screen.getByRole('heading', { name: 'GitHub' })).toBeInTheDocument()
    expect(screen.getAllByText('Connected', { selector: '[data-slot="badge"]' })).toHaveLength(4)
    fireEvent.click(screen.getByRole('radio', { name: 'Development' }))
    expect(screen.getByText('Linear')).toBeInTheDocument()
    expect(screen.queryByText('Notion')).not.toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Connect' })[0])
    expect(screen.getByRole('status')).toHaveTextContent(/not connected to a backend/)
  })

  it('connects a service with a stored secret when signed in', async () => {
    const catalog = [{ id: 'github', name: 'GitHub', description: 'Pull requests and issues.', category: 'Development', auth: 'OAuth' }]
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input)}`
      if (key === 'GET /api/users/me/integrations/catalog') return Response.json(catalog)
      if (key === 'GET /api/users/me/integrations') return Response.json([])
      if (key === 'POST /api/users/me/integrations') {
        const body = JSON.parse(String(init?.body))
        return Response.json(
          { id: 7, kind: body.kind, name: body.name, enabled: true, has_secret: Boolean(body.secret), status: 'configured', config: {}, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
          { status: 201 },
        )
      }
      throw new Error(`Unexpected request: ${key}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/integrations', '/integrations', <IntegrationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Connect' }))
    fireEvent.change(screen.getByLabelText('Token or secret'), { target: { value: 'tok123' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))
    expect(await screen.findByText('Integration saved.')).toBeInTheDocument()
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ kind: 'github', secret: { token: 'tok123' } })
  })
})
