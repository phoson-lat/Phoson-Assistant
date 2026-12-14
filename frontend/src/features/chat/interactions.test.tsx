import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { Composer, Message } from './chat-ui'
import { PendingInteractions } from './pending-interactions'

const APPROVAL = {
  id: 5,
  kind: 'sudo',
  summary: 'rm -rf /tmp/cache',
  detail: 'bash requested root execution in the sandbox',
  status: 'pending',
  task_id: 1,
  conversation_id: 2,
  created_at: '2026-01-01T00:00:00Z',
  expires_at: '2026-01-01T00:10:00Z',
}

describe('PendingInteractions', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows a sudo approval and sends the decision', async () => {
    let pending = true
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const key = `${init?.method ?? 'GET'} ${String(input)}`
        calls.push(key)
        if (key === 'GET /api/users/me/interactions/pending') {
          return Response.json({ approvals: pending ? [APPROVAL] : [], questions: [] })
        }
        if (key === 'POST /api/users/me/approvals/5/decide') {
          pending = false
          return Response.json({ ...APPROVAL, status: JSON.parse(String(init?.body)).decision })
        }
        throw new Error(`Unexpected request: ${key}`)
      }),
    )
    render(<PendingInteractions active />)
    expect(await screen.findByText('rm -rf /tmp/cache')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    await vi.waitFor(() => expect(calls).toContain('POST /api/users/me/approvals/5/decide'))
    await vi.waitFor(() => expect(screen.queryByText('rm -rf /tmp/cache')).not.toBeInTheDocument())
  })

  it('answers a multiple-choice question with free text', async () => {
    let pending = true
    const bodies: unknown[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const key = `${init?.method ?? 'GET'} ${String(input)}`
        if (key === 'GET /api/users/me/interactions/pending') {
          return Response.json({
            approvals: [],
            questions: pending
              ? [{
                  id: 9,
                  payload: {
                    title: 'Deploy',
                    questions: [{
                      id: 'q1', header: 'Auth', question: 'Which method?',
                      options: [{ id: 'a', label: 'Token' }, { id: 'b', label: 'OAuth' }],
                      multi_select: false, allow_other: true,
                    }],
                  },
                  status: 'pending', task_id: 1, conversation_id: 2,
                  created_at: '2026-01-01T00:00:00Z', expires_at: '2026-01-01T00:10:00Z',
                }]
              : [],
          })
        }
        if (key === 'POST /api/users/me/questions/9/answer') {
          pending = false
          bodies.push(JSON.parse(String(init?.body)))
          return Response.json({ id: 9, payload: {}, status: 'answered', task_id: 1, conversation_id: 2, created_at: '2026-01-01T00:00:00Z', expires_at: '2026-01-01T00:10:00Z' })
        }
        throw new Error(`Unexpected request: ${key}`)
      }),
    )
    render(<PendingInteractions active />)
    fireEvent.click(await screen.findByRole('button', { name: /Token/ }))
    fireEvent.change(screen.getByLabelText('Other answer for Auth'), { target: { value: 'maybe both' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send answers' }))
    await vi.waitFor(() => expect(bodies[0]).toEqual({ selections: { q1: ['a'] }, other: { q1: 'maybe both' } }))
  })
})

describe('Composer attachments', () => {
  it('attaches files dropped on the composer', () => {
    const onAttachFiles = vi.fn()
    render(<Composer onSend={() => {}} onAttachFiles={onAttachFiles} placeholder="Message your agent…" hint="hint" />)
    const file = new File(['hello'], 'note.txt', { type: 'text/plain' })
    fireEvent.drop(screen.getByPlaceholderText('Message your agent…'), { dataTransfer: { files: [file] } })
    expect(onAttachFiles).toHaveBeenCalledWith([file])
  })
})

describe('Message attachments', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('renders an uploaded image on the user turn', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Blob(['png-bytes'], { type: 'image/png' }))),
    )
    render(
      <Message
        message={{ id: '1', role: 'user', text: 'look at this', time: '10:00' }}
        onDecide={() => {}}
        attachments={[{ id: 7, filename: 'shot.png', mime_type: 'image/png', size_bytes: 10 }]}
      />,
    )
    const image = await screen.findByAltText('shot.png')
    expect(image).toBeInTheDocument()
  })
})
