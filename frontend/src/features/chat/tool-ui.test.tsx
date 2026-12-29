import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ReplyParts } from './tool-ui'
import type { ApprovalAsk } from './reply-parts'

const ask = (args: Record<string, unknown>): ApprovalAsk => ({ id: 1, tool: 'bash', callId: 'c1', args: JSON.stringify(args), status: 'pending' })

describe('ApprovalCard', () => {
  it('warns that a command runs as root', () => {
    render(<ReplyParts parts={[{ kind: 'approval', approval: ask({ command: 'chown -R phos .', as_root: true }) }]} />)
    const card = screen.getByRole('group', { name: 'Approval request' })
    expect(within(card).getByText('as root')).toBeInTheDocument()
    expect(within(card).getByText('chown -R phos .')).toBeInTheDocument()
    expect(within(card).getByText(/full control of the sandbox/)).toBeInTheDocument()
  })

  it('shows plain commands without the root warning', () => {
    render(<ReplyParts parts={[{ kind: 'approval', approval: ask({ command: 'ls' }) }]} />)
    expect(screen.queryByText('as root')).not.toBeInTheDocument()
    expect(screen.getByText('ls')).toBeInTheDocument()
  })

  it('shows the verdict and the whole review before asking', () => {
    const body = `Fix billing.\n${'Long reason. '.repeat(400)}THE END`
    const verdict = (value: string): ApprovalAsk => ({ id: 2, tool: 'github_review_verdict', callId: 'c2', status: 'pending', args: JSON.stringify({ repository: 'octo/api', number: 4, verdict: value, body }) })
    const { unmount } = render(<ReplyParts parts={[{ kind: 'approval', approval: verdict('request_changes') }]} />)
    expect(screen.getByText('octo/api#4')).toBeInTheDocument()
    const details = screen.getByLabelText('What it will do')
    expect(within(details).getByText('Request changes')).toBeInTheDocument()
    expect(within(details).getByText(/^Fix billing[^]*THE END$/)).toBeInTheDocument()
    unmount()
    render(<ReplyParts parts={[{ kind: 'approval', approval: verdict('approve') }]} />)
    expect(within(screen.getByLabelText('What it will do')).getByText('Approve')).toBeInTheDocument()
  })

  it('shows the part of a long command its summary cuts off', () => {
    render(<ReplyParts parts={[{ kind: 'approval', approval: ask({ command: `echo ${'x'.repeat(100)} && rm -rf out` }) }]} />)
    expect(within(screen.getByLabelText('What it will do')).getByText(/rm -rf out$/)).toBeInTheDocument()
  })
})

describe('ActionView', () => {
  const approval = (tool: string, args: Record<string, unknown>): ApprovalAsk => ({ id: 9, tool, callId: 'c', status: 'pending', args: JSON.stringify(args) })
  const show = (tool: string, args: Record<string, unknown>) => render(<ReplyParts parts={[{ kind: 'approval', approval: approval(tool, args) }]} />)

  it('lays out a review with its comments on lines, keeping what it does not know', () => {
    show('github_review', { repository: 'octo/api', number: 4, body: 'Looks **risky**', comments: [{ path: 'a.py', line: 3, body: 'Leaks', side: 'LEFT' }], extra: { force: true } })
    expect(screen.getByRole('link', { name: /octo\/api#4/ })).toHaveAttribute('href', 'https://github.com/octo/api/pull/4')
    expect(screen.getByText('Looks **risky**')).toBeInTheDocument()
    for (const text of ['a.py:3', 'Leaks', 'LEFT', 'force', 'true']) expect(screen.getByText(text)).toBeInTheDocument()
  })

  it('lays out a message and lists its other arguments', () => {
    show('mcp_gmail_send', { to: ['ana@example.com', 'bo@example.com'], subject: 'Hi', body: 'See you', send_at: 'now' })
    expect(screen.getByText('ana@example.com, bo@example.com')).toBeInTheDocument()
    for (const text of ['See you', 'Send at', 'now']) expect(screen.getByText(text)).toBeInTheDocument()
  })

  it('keeps values, keys and types apart', () => {
    show('mcp_crm_update', { dry_run: true, dryRun: 'false', note: '', owner: null, options: { max_items: 1 }, as_root: true })
    for (const text of ['dry_run', 'dryRun', '"false"', 'empty', 'null', 'max_items', 'As root']) expect(screen.getByText(text)).toBeInTheDocument()
  })

  it('keeps the fields of object recipients and object comment locations', () => {
    show('mcp_mail_send', { to: [{ email: 'ana@example.com' }], body: 'Hi' })
    expect(screen.getByText('ana@example.com')).toBeInTheDocument()
    show('github_review', { repository: 'octo/api', comments: [{ path: { file: 'a' }, body: 'x' }] })
    expect(screen.getByText('{"file":"a"}')).toBeInTheDocument()
  })

  it('says when a patch only changes the final newline, and offers the arguments as sent', () => {
    show('patch_file', { path: 'a.txt', old_content: 'x', new_content: 'x\n' })
    expect(screen.getByText('The change adds a newline at the end.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Show exact arguments' }))
    expect(screen.getByText('{"path":"a.txt","old_content":"x","new_content":"x\\n"}')).toBeInTheDocument()
  })

  it('shows numbers the browser would round as they were sent', () => {
    const args = '{"id":9007199254740993,"force":true,"as_root":true}'
    render(<ReplyParts parts={[{ kind: 'approval', approval: { id: 9, tool: 'mcp_crm_delete', callId: 'c', status: 'pending', args } }]} />)
    expect(screen.getByText(args)).toBeInTheDocument()
  })
})

describe('QuestionCard', () => {
  const question = (status: ApprovalAsk['status'] = 'pending'): ApprovalAsk => ({
    id: 4, tool: 'ask_user', callId: 'q1', status,
    args: JSON.stringify({ title: 'Project setup', questions: [
      { id: 'db', header: 'Database', question: 'Which database?', options: [{ id: 'pg', label: 'PostgreSQL', description: 'Recommended' }, { id: 'my', label: 'MySQL' }], multi_select: false, allow_other: true },
      { id: 'extras', header: 'Extras', question: 'Which extras?', options: [{ id: 'redis', label: 'Redis' }, { id: 's3', label: 'S3' }], multi_select: true, allow_other: false },
    ] }),
  })
  afterEach(() => vi.unstubAllGlobals())

  it('sends the chosen options and written answers', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 4, status: 'answered' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<ReplyParts parts={[{ kind: 'approval', approval: question() }]} />)
    const card = screen.getByRole('group', { name: 'Questions from the agent' })
    expect(within(card).getByText('Project setup')).toBeInTheDocument()
    const send = within(card).getByRole('button', { name: 'Send answers' })
    expect(send).toBeDisabled()
    fireEvent.click(within(card).getByRole('radio', { name: /PostgreSQL/ }))
    fireEvent.click(within(card).getByRole('radio', { name: /MySQL/ }))
    expect(within(card).getByRole('radio', { name: /PostgreSQL/ })).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(within(card).getByRole('checkbox', { name: 'Redis' }))
    fireEvent.click(within(card).getByRole('checkbox', { name: 'S3' }))
    // Only questions that allow it take a written answer.
    expect(within(card).getAllByPlaceholderText('Something else…')).toHaveLength(1)
    fireEvent.click(send)
    expect(await within(card).findByText('You answered')).toBeInTheDocument()
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/approvals/4/answer')
    expect(JSON.parse(init.body as string)).toEqual({ answers: { db: { selected: ['my'], other: '' }, extras: { selected: ['redis', 's3'], other: '' } } })
  })

  it('skips the questions', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 4, status: 'rejected' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<ReplyParts parts={[{ kind: 'approval', approval: question() }]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    expect(await screen.findByText('You skipped these questions')).toBeInTheDocument()
    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ decision: 'reject' })
  })

  it('shows answered questions without the controls', () => {
    render(<ReplyParts parts={[{ kind: 'approval', approval: question('answered') }]} />)
    expect(screen.getByText('You answered')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send answers' })).not.toBeInTheDocument()
  })
})

describe('Tool groups', () => {
  it('stay folded while the agent works, counting calls by tool as they happen', () => {
    const bash = (callId: string, status: 'running' | 'completed', command: string) =>
      ({ kind: 'tool', tool: { callId, tool: 'bash', status, args: JSON.stringify({ command }) } }) as const
    const { rerender } = render(<ReplyParts parts={[bash('b1', 'running', 'ls')]} streaming />)
    const group = screen.getByRole('button', { name: /Using tools/ })
    expect(group).toHaveAttribute('aria-expanded', 'false')
    expect(group).toHaveTextContent('command ×1')
    expect(group).toHaveTextContent('running command')
    rerender(<ReplyParts parts={[bash('b1', 'completed', 'ls'), bash('b2', 'running', 'pwd')]} streaming />)
    expect(screen.getByRole('button', { name: /Using tools/ })).toHaveTextContent('command ×2')
    expect(screen.getByRole('button', { name: /Using tools/ })).toHaveTextContent('pwd')
    rerender(<ReplyParts parts={[bash('b1', 'completed', 'ls'), bash('b2', 'completed', 'pwd')]} />)
    expect(screen.getByRole('button', { name: /2 tools used/ })).toHaveAttribute('aria-expanded', 'false')
  })
})

describe('Files from the agent', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows the images and files a tool shared, even once its group is closed', async () => {
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:shared'), revokeObjectURL: vi.fn() }))
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['x'], { type: 'image/png' }), { status: 200 })))
    const plot = { id: 7, filename: 'plot.png', mime_type: 'image/png', size_bytes: 10 }
    const report = { id: 8, filename: 'report.csv', mime_type: 'text/csv', size_bytes: 2048 }
    render(
      <ReplyParts
        parts={[
          { kind: 'tool', tool: { callId: 'v1', tool: 'view_image', status: 'completed', files: [plot] } },
          { kind: 'tool', tool: { callId: 's1', tool: 'send_file', status: 'completed', files: [report] } },
          { kind: 'text', text: 'Here is your plot.' },
        ]}
      />,
    )
    const files = screen.getByLabelText('Files from the agent')
    expect(await within(files).findByRole('img', { name: 'plot.png' })).toHaveAttribute('src', 'blob:shared')
    expect(within(files).getByText('report.csv')).toBeInTheDocument()
    expect(await within(files).findByRole('link', { name: 'Download report.csv' })).toBeInTheDocument()
  })
})

describe('File edits', () => {
  it('shows a file the agent wrote as a diff, and a failed edit as a row with its error', () => {
    render(
      <ReplyParts
        parts={[
          { kind: 'tool', tool: { callId: 'w1', tool: 'write_file', status: 'completed', args: JSON.stringify({ path: 'src/hello.py', content: 'print("hi")\nprint("bye")\n' }), result: 'Created src/hello.py (24 bytes)' } },
          { kind: 'tool', tool: { callId: 'p1', tool: 'patch_file', status: 'failed', args: JSON.stringify({ path: 'a.ts', old_content: 'x', new_content: 'y' }), error: 'old_content not found in a.ts' } },
        ]}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: /2 tools used/ }))
    const diff = screen.getByRole('button', { name: /src\/hello\.py/ })
    expect(diff).toHaveAttribute('aria-expanded', 'false')
    expect(within(diff).getByText('+2')).toBeInTheDocument()
    fireEvent.click(diff)
    expect(screen.getByText('print("bye")')).toBeInTheDocument()
    expect(screen.getByText('old_content not found in a.ts')).toBeInTheDocument()
  })

  it('takes ids that are also names of object properties', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 4, status: 'answered' }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const entry = (id: string, label: string) => ({ id, header: id, question: `${id}?`, options: [{ id: 'a', label }], multi_select: false, allow_other: false })
    const approval: ApprovalAsk = { id: 4, tool: 'ask_user', callId: 'q1', status: 'pending', args: JSON.stringify({ title: 'T', questions: [entry('constructor', 'One'), entry('__proto__', 'Two')] }) }
    render(<ReplyParts parts={[{ kind: 'approval', approval }]} />)
    fireEvent.click(screen.getByRole('radio', { name: 'One' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Two' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }))
    expect(await screen.findByText('You answered')).toBeInTheDocument()
    const body = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body
    expect(body).toBe('{"answers":{"constructor":{"selected":["a"],"other":""},"__proto__":{"selected":["a"],"other":""}}}')
  })
})
