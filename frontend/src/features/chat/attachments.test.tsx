import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { postMessageWithFiles } from '@/lib/api'
import { Composer, Message } from './chat-ui'

const file = (name: string, size: number, type = 'text/plain') => new File([new Uint8Array(size)], name, { type })
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() }))
})
afterEach(() => vi.unstubAllGlobals())

describe('Composer attachments', () => {
  it('attaches, removes and sends files, refusing what the server would', async () => {
    const onSend = vi.fn(async () => true)
    render(<Composer onSend={onSend} allowFiles placeholder="Message" hint="hint" />)
    const picker = screen.getByLabelText('Choose files')
    fireEvent.change(picker, { target: { files: [file('notes.txt', 3), file('huge.bin', 10 * 1024 * 1024 + 1), file('empty.txt', 0)] } })
    const pending = screen.getByRole('list', { name: 'Files to send' })
    expect(within(pending).getByText('notes.txt')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('huge.bin is larger than 10 MB. empty.txt is empty.')

    // Files alone are enough to send.
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled()
    fireEvent.drop(screen.getByLabelText('Message').closest('.dashboard-panel')!, { dataTransfer: { files: [file('photo.png', 5, 'image/png')], types: ['Files'] } })
    fireEvent.click(within(pending).getByRole('button', { name: 'Remove notes.txt' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1))
    const [text, sent] = onSend.mock.calls[0] as unknown as [string, File[]]
    expect([text, sent.map(item => item.name)]).toEqual(['', ['photo.png']])
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Files to send' })).not.toBeInTheDocument())
  })

  it('keeps the files when sending fails, and takes pasted files', async () => {
    render(<Composer onSend={async () => false} allowFiles placeholder="Message" hint="hint" />)
    fireEvent.paste(screen.getByLabelText('Message'), { clipboardData: { files: [file('shot.png', 4, 'image/png')] } })
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled())
    expect(screen.getByRole('list', { name: 'Files to send' })).toHaveTextContent('shot.png')
  })

  it('limits a message to ten files', () => {
    render(<Composer onSend={() => true} allowFiles placeholder="Message" hint="hint" />)
    fireEvent.change(screen.getByLabelText('Choose files'), { target: { files: Array.from({ length: 12 }, (_, i) => file(`f${i}.txt`, 1)) } })
    expect(within(screen.getByRole('list', { name: 'Files to send' })).getAllByRole('listitem')).toHaveLength(10)
    expect(screen.getByRole('alert')).toHaveTextContent('at most 10 files')
  })

  it('offers no attaching where files are not supported', () => {
    render(<Composer onSend={() => true} placeholder="Message" hint="hint" />)
    expect(screen.queryByLabelText('Choose files')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Attach file (coming soon)' })).toBeDisabled()
  })
})

describe('Sending files', () => {
  it('uploads each file, then sends the message with their ids', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${String(input)}`
      calls.push(key)
      if (key === 'POST /api/conversations/7/attachments') return json({ id: calls.length, filename: 'a.txt', mime_type: 'text/plain', size_bytes: 1 }, 201)
      if (key === 'POST /api/conversations/7/messages') return json({ id: 9, conversation_id: 7, role: 'user', content: 'hi', created_at: '', ...JSON.parse(init!.body as string) }, 202)
      throw new Error(key)
    }))
    const saved = await postMessageWithFiles(7, 'hi', [file('a.txt', 1), file('b.txt', 1)])
    expect(calls).toEqual(['POST /api/conversations/7/attachments', 'POST /api/conversations/7/attachments', 'POST /api/conversations/7/messages'])
    expect((saved as unknown as { attachment_ids: number[] }).attachment_ids).toEqual([1, 2])
  })
})

describe('Message attachments', () => {
  it('shows images in place and other files as downloads', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob(['x']), { status: 200 })))
    render(
      <Message
        message={{ id: '1', role: 'user', text: '', time: '10:00' }}
        onDecide={() => {}}
        attachments={[
          { id: 1, filename: 'cat.png', mime_type: 'image/png', size_bytes: 2048 },
          { id: 2, filename: 'data.csv', mime_type: 'text/csv', size_bytes: 10 },
        ]}
      />,
    )
    expect(await screen.findByRole('img', { name: 'cat.png' })).toHaveAttribute('src', 'blob:preview')
    expect(await screen.findByRole('link', { name: 'Download data.csv' })).toHaveAttribute('download', 'data.csv')
    expect(screen.getByText('10 B')).toBeInTheDocument()
  })
})
