import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderAt } from '@/test/render'
import IntegrationsPage from './IntegrationsPage'

vi.mock('@/lib/github-redirect', () => ({ submitManifest: vi.fn() }))
import { submitManifest } from '@/lib/github-redirect'

const json = (body: unknown, status = 200) =>
  status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const empty = { app: null, installations: [], deliveries: [] }
const app = {
  app_id: 4242, slug: 'phoson-abc', name: 'Phoson abc', html_url: 'https://github.com/apps/phoson-abc', owner_login: 'octo',
  webhook_url: 'https://smee.io/test', install_url: 'https://github.com/apps/phoson-abc/installations/new', created_at: '2026-12-15T10:00:00Z',
}
const installation = {
  id: 77, account_login: 'octo-org', account_type: 'Organization', repository_selection: 'selected', suspended: false,
  settings_url: 'https://github.com/organizations/octo-org/settings/installations/77',
}
const connected = {
  app, installations: [installation],
  deliveries: [{ delivery_id: 'd1', event: 'pull_request', action: 'opened', repository: 'octo-org/api', outcome: 'received', received_at: new Date().toISOString() }],
}

function mockServer(routes: Record<string, () => Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`
    const reply = routes[key] ?? (key === 'GET /api/mcp/servers' || key === 'GET /api/integrations/oauth' ? () => json([]) : undefined)
    if (!reply) throw new Error(`Unexpected request: ${key}`)
    return reply()
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const body = (fetchMock: ReturnType<typeof mockServer>, key: string) => {
  const call = fetchMock.mock.calls.find(([input, init]) => `${init?.method ?? 'GET'} ${String(input)}` === key)
  return JSON.parse(call![1]!.body as string)
}

describe('IntegrationsPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.mocked(submitManifest).mockReset()
  })

  it('creates the GitHub App by posting the manifest to GitHub', async () => {
    const fetchMock = mockServer({
      'GET /api/github': () => json(empty),
      'POST /api/github/manifest': () => json({ action: 'https://github.com/organizations/octo-org/settings/apps/new?state=s', manifest: '{"name":"x"}', warning: null }),
    })
    renderAt('/integrations', '/integrations/*', <IntegrationsPage />)
    const form = await screen.findByRole('form', { name: 'Create a GitHub App' })
    // The page runs on localhost in tests: GitHub could not reach the default webhook URL.
    expect(within(form).getByRole('note')).toHaveTextContent(/smee\.io/)
    fireEvent.change(within(form).getByLabelText(/Organization/), { target: { value: 'octo-org' } })
    fireEvent.change(within(form).getByLabelText(/Webhook URL/), { target: { value: 'https://smee.io/test' } })
    expect(within(form).queryByRole('note')).not.toBeInTheDocument()
    fireEvent.click(within(form).getByRole('button', { name: 'Create on GitHub' }))
    await waitFor(() => expect(submitManifest).toHaveBeenCalledWith('https://github.com/organizations/octo-org/settings/apps/new?state=s', '{"name":"x"}'))
    expect(body(fetchMock, 'POST /api/github/manifest')).toEqual({ origin: window.location.origin, webhook_url: 'https://smee.io/test', organization: 'octo-org' })
    expect(screen.getAllByText('Soon').length).toBeGreaterThan(2)
  })

  it('opens the MCP form filled in from a link, without connecting anything', async () => {
    const fetchMock = mockServer({ 'GET /api/github': () => json(empty) })
    renderAt('/integrations?mcp_name=sentry&mcp_url=https%3A%2F%2Fmcp.sentry.dev%2Fmcp', '/integrations/*', <IntegrationsPage />)
    const form = await screen.findByRole('form', { name: 'Connect an MCP server' })
    expect(within(form).getByLabelText(/^Name/)).toHaveValue('sentry')
    expect(within(form).getByLabelText(/Server URL/)).toHaveValue('https://mcp.sentry.dev/mcp')
    expect(within(form).getByText(/Check the address/)).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
    fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('form', { name: 'Connect an MCP server' })).not.toBeInTheDocument()
  })

  it('finishes the app creation when GitHub sends the browser back', async () => {
    const fetchMock = mockServer({
      'POST /api/github/manifest/complete': () => json({ ...connected, installations: [], deliveries: [] }),
      'GET /api/github': () => json({ ...connected, installations: [], deliveries: [] }),
    })
    renderAt('/integrations/github/created?code=abc&state=st', '/integrations/*', <IntegrationsPage />)
    expect(await screen.findByRole('status')).toHaveTextContent('GitHub App created')
    expect(body(fetchMock, 'POST /api/github/manifest/complete')).toEqual({ code: 'abc', state: 'st' })
    expect(screen.getByText('Not installed')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Install on GitHub' })).toHaveAttribute('href', app.install_url)
  })

  it('records an installation and shows its repositories and recent events', async () => {
    mockServer({
      'POST /api/github/installations/77/sync': () => json(connected),
      'GET /api/github': () => json(connected),
      'GET /api/github/installations/77/repositories': () =>
        json([{ full_name: 'octo-org/api', private: true, default_branch: 'main', html_url: 'https://github.com/octo-org/api' }]),
    })
    renderAt('/integrations/github/installed?installation_id=77&setup_action=install', '/integrations/*', <IntegrationsPage />)
    expect(await screen.findByRole('status')).toHaveTextContent('GitHub App installed')
    expect(screen.getByText('Connected')).toBeInTheDocument()
    expect(within(screen.getByRole('list', { name: 'Recent GitHub events' })).getByText('pull_request.opened')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Repositories' }))
    const repositories = await screen.findByRole('list', { name: 'Repositories of octo-org' })
    expect(within(repositories).getByRole('link', { name: 'octo-org/api' })).toBeInTheDocument()
  })

  it('shows why the GitHub setup did not finish', async () => {
    mockServer({
      'POST /api/github/manifest/complete': () => json({ detail: 'This GitHub setup link expired or was not started here. Start again.' }, 400),
      'GET /api/github': () => json(empty),
    })
    renderAt('/integrations/github/created?code=abc&state=old', '/integrations/*', <IntegrationsPage />)
    expect(await screen.findByRole('status')).toHaveTextContent(/expired/)
    expect(await screen.findByRole('form', { name: 'Create a GitHub App' })).toBeInTheDocument()
  })

  it('disconnects after confirming', async () => {
    mockServer({ 'GET /api/github': () => json(connected), 'DELETE /api/github': () => json(null, 204) })
    renderAt('/integrations', '/integrations/*', <IntegrationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
    expect(screen.getByText(/Agents lose GitHub access/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }))
    expect(await screen.findByRole('status')).toHaveTextContent(/still exists on GitHub/)
    expect(await screen.findByRole('form', { name: 'Create a GitHub App' })).toBeInTheDocument()
  })

  it('connects a remote MCP server with a token', async () => {
    const server = { id: 1, name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp', command: '', enabled: true, has_secrets: true, tools: ['create_issue'], created_at: '2026-12-22T10:00:00Z' }
    const fetchMock = mockServer({ 'GET /api/github': () => json(empty), 'POST /api/mcp/servers': () => json(server, 201) })
    renderAt('/integrations', '/integrations/*', <IntegrationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }))
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'linear' } })
    fireEvent.change(screen.getByLabelText(/^Server URL/), { target: { value: 'https://mcp.linear.app/mcp' } })
    fireEvent.change(screen.getByLabelText(/^Token \(optional\)/), { target: { value: 'lin_api_x' } })
    fireEvent.click(within(screen.getByRole('form', { name: 'Connect an MCP server' })).getByRole('button', { name: 'Connect' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Connected linear: 1 tool.')
    expect(body(fetchMock, 'POST /api/mcp/servers')).toEqual({ name: 'linear', transport: 'http', url: 'https://mcp.linear.app/mcp', token: 'lin_api_x', header: 'Authorization' })
    expect(within(screen.getByRole('list', { name: 'Connected MCP servers' })).getByText('create_issue')).toBeInTheDocument()
  })

  it('connects a command with its environment variables', async () => {
    const server = { id: 2, name: 'db', transport: 'stdio', url: '', command: 'npx -y some-server', enabled: true, has_secrets: true, tools: [], created_at: '2026-12-22T10:00:00Z' }
    const fetchMock = mockServer({ 'GET /api/github': () => json(empty), 'POST /api/mcp/servers': () => json(server, 201) })
    renderAt('/integrations', '/integrations/*', <IntegrationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }))
    fireEvent.click(screen.getByRole('button', { name: 'Command (stdio)' }))
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'db' } })
    fireEvent.change(screen.getByLabelText(/^Command/, { selector: 'input' }), { target: { value: 'npx -y some-server' } })
    fireEvent.change(screen.getByLabelText(/^Environment variables/), { target: { value: 'API_KEY=a=b\n\nMODE= read ' } })
    fireEvent.click(within(screen.getByRole('form', { name: 'Connect an MCP server' })).getByRole('button', { name: 'Connect' }))
    await screen.findByRole('status')
    expect(body(fetchMock, 'POST /api/mcp/servers')).toEqual({ name: 'db', transport: 'stdio', command: 'npx -y some-server', env: { API_KEY: 'a=b', MODE: ' read ' } })
  })

  it('accepts a whole header line and says which field was refused', async () => {
    const fetchMock = mockServer({ 'GET /api/github': () => json(empty), 'POST /api/mcp/servers': () => json({ detail: [{ loc: ['body', 'url'], msg: 'String should have at most 500 characters' }] }, 422) })
    renderAt('/integrations', '/integrations/*', <IntegrationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }))
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'docs' } })
    fireEvent.change(screen.getByLabelText(/^Server URL/), { target: { value: 'https://example.org/mcp' } })
    fireEvent.change(screen.getByLabelText(/^Token header/), { target: { value: 'Authorization: Bearer abc' } })
    fireEvent.click(within(screen.getByRole('form', { name: 'Connect an MCP server' })).getByRole('button', { name: 'Connect' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Server URL: String should have at most 500 characters')
    expect(body(fetchMock, 'POST /api/mcp/servers')).toMatchObject({ header: 'Authorization', token: 'Bearer abc' })
  })

  it('signs in to a service and leaves for its approval page', async () => {
    const assign = vi.fn()
    vi.stubGlobal('location', { ...window.location, assign })
    const fetchMock = mockServer({ 'GET /api/github': () => json(empty), 'POST /api/integrations/oauth/notion/start': () => json({ authorize_url: 'https://mcp.notion.com/authorize?state=s' }) })
    renderAt('/integrations', '/integrations/*', <IntegrationsPage />)
    const card = (await screen.findByRole('heading', { name: 'Notion' })).closest('div.min-w-0.p-4') as HTMLElement
    fireEvent.click(within(card).getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://mcp.notion.com/authorize?state=s'))
    expect(body(fetchMock, 'POST /api/integrations/oauth/notion/start')).toMatchObject({ redirect_uri: `${window.location.origin}/integrations/oauth/callback` })
  })

  it('finishes a sign-in when the service sends the browser back', async () => {
    const connection = { provider: 'linear', connected: true, client_id: '', servers: [{ name: 'linear', tools: ['a', 'b'], enabled: true }] }
    const fetchMock = mockServer({ 'GET /api/github': () => json(empty), 'POST /api/integrations/oauth/complete': () => json(connection), 'GET /api/integrations/oauth': () => json([connection]) })
    renderAt('/integrations/oauth/callback?code=c1&state=s1', '/integrations/*', <IntegrationsPage />)
    expect(await screen.findByText('linear: 2 tools')).toBeInTheDocument()
    expect(body(fetchMock, 'POST /api/integrations/oauth/complete')).toEqual({ code: 'c1', state: 's1' })
  })

  it('offers to sign in when an MCP server asks for it, showing where it goes', async () => {
    const fetchMock = mockServer({
      'GET /api/github': () => json(empty),
      'POST /api/mcp/servers': () => json({ detail: 'This server asks you to sign in' }, 428),
      'POST /api/integrations/oauth/mcp/start': () => json({ authorize_url: 'https://dok.example.com/authorize?state=s' }),
    })
    renderAt('/integrations', '/integrations/*', <IntegrationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Add server' }))
    fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: 'dokploy' } })
    fireEvent.change(screen.getByLabelText('Server URL'), { target: { value: 'https://dok.example.com/api/mcp' } })
    const form = screen.getByRole('form', { name: 'Connect an MCP server' })
    fireEvent.click(within(form).getByRole('button', { name: 'Connect' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to dokploy' }))
    expect(await screen.findByRole('link', { name: 'Continue to dok.example.com' })).toHaveAttribute('href', 'https://dok.example.com/authorize?state=s')
    expect(body(fetchMock, 'POST /api/integrations/oauth/mcp/start')).toMatchObject({ name: 'dokploy', url: 'https://dok.example.com/api/mcp', transport: 'http' })
  })

  it('shows a server’s icon and lets it be removed', async () => {
    const server = { id: 5, name: 'dokploy', transport: 'http', url: 'https://dok.example.com/api/mcp', command: '', enabled: true,
      has_secrets: false, tools: ['list'], created_at: '2026-12-28T00:00:00Z', icon: 'data:image/png;base64,AAAA' }
    const fetchMock = mockServer({
      'GET /api/github': () => json(empty),
      'GET /api/mcp/servers': () => json([server]),
      'PUT /api/mcp/servers/5/icon': () => json({ ...server, icon: null }),
    })
    renderAt('/integrations', '/integrations/*', <IntegrationsPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Change the icon of dokploy' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove icon' }))
    await waitFor(() => expect(body(fetchMock, 'PUT /api/mcp/servers/5/icon')).toEqual({ icon: null }))
  })
})
