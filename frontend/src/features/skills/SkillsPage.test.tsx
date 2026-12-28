import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderAt } from '@/test/render'
import SkillsPage from './SkillsPage'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const waiting = { id: 3, name: 'review-pr', description: 'Reviews.', enabled: false, approved: false, pending: true, source: '', updated_at: '2026-12-28T10:00:00Z' }
const detail = { ...waiting, instructions: '', proposed_description: 'Reviews.', proposed_instructions: '**Read** the diff. <!-- and this -->', proposed_source: null, revision: 2, files: {}, proposed_files: { 'scripts/run.py': 'print("hi")' } }

describe('SkillsPage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows the whole text of a proposed skill, as written, before approving that version', async () => {
    let approved = false
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input)}`
      if (key === 'GET /api/skills') return json([approved ? { ...waiting, approved: true, enabled: true, pending: false } : waiting])
      if (key === 'GET /api/skills/3') return json(detail)
      if (key === 'POST /api/skills/3/approve') {
        approved = true
        return json({ ...detail, approved: true, pending: false, enabled: true, instructions: detail.proposed_instructions })
      }
      throw new Error(`Unexpected request: ${key}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/skills?review=3', '/skills', <SkillsPage />)
    expect(await screen.findByLabelText('Proposed instructions')).toHaveTextContent('**Read** the diff. <!-- and this -->')
    expect(screen.getByLabelText('scripts/run.py')).toHaveTextContent('print("hi")')
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(await screen.findByText('Active')).toBeInTheDocument()
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(JSON.parse(call[1]!.body as string)).toEqual({ revision: 2 })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument())
  })
})
