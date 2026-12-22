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

const open = async (...groups: string[]) => {
  for (const group of groups) fireEvent.click(await screen.findByRole('button', { name: new RegExp(`^${group}`) }))
}

describe('ToolsPage', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('saves a tool policy', async () => {
    const fetchMock = mockTools(() => json(tool('sandbox_exec', 'Run commands', 'Sandbox', 'ask')))
    renderAt('/tools', '/tools', <ToolsPage />)
    await open('Sandbox')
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
    await open('Sandbox', 'GitHub')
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
    await open('Sandbox', 'Memory')
    const group = await screen.findByRole('radiogroup', { name: 'Policy for Run commands' })
    fireEvent.click(within(group).getByRole('radio', { name: 'Ask' }))
    expect(within(group).getByRole('radio', { name: 'Deny' })).toBeDisabled()
    expect(within(screen.getByRole('radiogroup', { name: 'Policy for Update memory' })).getByRole('radio', { name: 'Deny' })).toBeEnabled()
    await waitFor(() => expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(true))
    answer()
    await waitFor(() => expect(within(group).getByRole('radio', { name: 'Deny' })).toBeEnabled())
  })

  it('sets a whole group at once, leaving locked tools, and searches across groups', async () => {
    const list = [tool('mcp_docs_read_file', 'read_file', 'MCP · docs', 'ask'), tool('mcp_docs_delete_file', 'delete_file', 'MCP · docs', 'ask'), tool('verdict', 'Verdict', 'MCP · docs', 'ask', true)]
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json(list)
      const found = list.find(item => String(input) === `/api/tools/${item.name}/policy`)!
      return json({ ...found, ...JSON.parse(init.body as string) })
    })
    vi.stubGlobal('fetch', fetchMock)
    renderAt('/tools', '/tools', <ToolsPage />)
    fireEvent.click(within(await screen.findByRole('radiogroup', { name: 'Policy for all docs tools' })).getByRole('radio', { name: 'Allow' }))
    // A connected server's tools are only allowed all at once after confirming.
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('button', { name: 'Allow all' })).not.toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Policy for all docs tools' })).getByRole('radio', { name: 'Allow' }))
    fireEvent.click(screen.getByRole('button', { name: 'Allow all' }))
    expect(await screen.findByText(/docs: 2 set to Allow/)).toBeInTheDocument()
    expect(screen.getByText('Set all 2')).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(2)
    expect(screen.queryByRole('radiogroup', { name: 'Policy for Delete file' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'delete' } })
    expect(screen.getByRole('radiogroup', { name: 'Policy for Delete file' })).toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Policy for Read file' })).not.toBeInTheDocument()
    // A match can still be folded away.
    await open('docs')
    expect(screen.queryByRole('radiogroup', { name: 'Policy for Delete file' })).not.toBeInTheDocument()
  })

  it('holds every tool of a group while saving it, and keeps similar names apart', async () => {
    let answer = () => {}
    const list = [tool('mcp_docs_read_file', 'read_file', 'MCP · docs', 'ask'), tool('mcp_docs_read_file_1', 'read-file', 'MCP · docs', 'ask')]
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'PUT') return json(list)
      await new Promise<void>(resolve => (answer = resolve))
      return json({ detail: 'Nope' }, 500)
    }))
    renderAt('/tools', '/tools', <ToolsPage />)
    await open('docs')
    const other = screen.getByRole('radiogroup', { name: 'Policy for read-file' })
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Policy for all docs tools' })).getByRole('radio', { name: 'Allow' }))
    fireEvent.click(screen.getByRole('button', { name: 'Allow all' }))
    expect(within(other).getByRole('radio', { name: 'Deny' })).toBeDisabled()
    await waitFor(() => expect(screen.getByRole('radiogroup', { name: 'Policy for read_file' })).toBeInTheDocument())
    answer()
    expect(await screen.findByText(/0 of 2 changed/)).toBeInTheDocument()
    await waitFor(() => expect(within(other).getByRole('radio', { name: 'Deny' })).toBeEnabled())
  })
})
