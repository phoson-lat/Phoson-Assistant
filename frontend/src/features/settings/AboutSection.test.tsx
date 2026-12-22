import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AboutSection } from './AboutSection'

const version = { current: '0.1.0', latest: '0.2.0', update_available: true, release_url: null, notes: null }
const idle = { supported: true, state: 'idle', version: null, message: null, updated_at: null }

function mockServer(status = idle, info = version) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const body = url.endsWith('/version/update')
      ? init?.method === 'POST'
        ? { ...status, state: 'requested', version: '0.2.0', message: 'Waiting for the updater' }
        : status
      : info
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => vi.unstubAllGlobals())

describe('AboutSection', () => {
  it('asks for confirmation before updating', async () => {
    const fetchMock = mockServer()
    render(<AboutSection canUpdate />)
    fireEvent.click(await screen.findByRole('button', { name: 'Update to 0.2.0' }))
    expect(fetchMock).not.toHaveBeenCalledWith('/api/version/update', expect.objectContaining({ method: 'POST' }))
    fireEvent.click(screen.getByRole('button', { name: 'Update now' }))
    expect(await screen.findByText('Waiting for the updater')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/version/update', expect.objectContaining({ method: 'POST' }))
  })

  it('explains how to enable updates when the host cannot install them', async () => {
    mockServer({ ...idle, supported: false })
    render(<AboutSection canUpdate />)
    expect(await screen.findByText('./install.sh')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Update to/ })).not.toBeInTheDocument()
  })

  it('checks again on request and offers nothing when up to date', async () => {
    const fetchMock = mockServer(idle, { ...version, latest: '0.1.0', update_available: false })
    render(<AboutSection canUpdate />)
    expect(await screen.findByText('You are up to date.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('You are up to date.')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/version/check', expect.objectContaining({ method: 'POST' }))
  })
})
