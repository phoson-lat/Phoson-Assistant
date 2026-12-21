import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MarkdownRenderer } from '@/components/markdown/markdown-renderer'
import { AttachmentPreview } from '@/features/chat/attachments'
import type { Attachment } from '@/lib/api'
import { FileViewerPanel, FileViewerProvider } from './file-viewer'
import { ReplyFilesProvider } from './reply-files'

// Ids unique to this file: downloaded bytes are cached by id across tests.
const chart: Attachment = { id: 901, filename: 'chart.png', mime_type: 'image/png', size_bytes: 40, source_path: 'viz/chart.png' }
const data: Attachment = { id: 902, filename: 'data.csv', mime_type: 'text/csv', size_bytes: 12, source_path: 'out/data.csv' }
const page: Attachment = { id: 903, filename: 'report.html', mime_type: 'text/html', size_bytes: 60, source_path: 'report.html' }
const upload: Attachment = { id: 904, filename: 'photo.png', mime_type: 'image/png', size_bytes: 30 }

const bodies: Record<number, string> = {
  901: 'png',
  902: 'a,b\n1,2',
  903: '<h1>Quarterly report</h1><script>parent.document.title = "pwned"</script>',
  904: 'png',
}

beforeEach(() => {
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:file'), revokeObjectURL: vi.fn() }))
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const id = Number(String(input).split('/').pop())
    return bodies[id] ? new Response(bodies[id], { status: 200 }) : new Response('{"detail":"Attachment not found"}', { status: 404 })
  }))
})
afterEach(() => vi.unstubAllGlobals())

function renderReply(content: string, files: Attachment[], waiting = false) {
  return render(
    <FileViewerProvider>
      <ReplyFilesProvider files={files} waiting={waiting}>
        <MarkdownRenderer content={content} />
      </ReplyFilesProvider>
      <FileViewerPanel />
    </FileViewerProvider>,
  )
}

describe('Files a reply names', () => {
  it('shows images in place and opens linked files in the viewer', async () => {
    renderReply('Here: ![Monthly signups](./viz/chart.png) and [the data](out/data.csv). ![old](attachments/904/photo.png) ![gone](nope.png)', [chart, data, upload])
    expect(await screen.findByRole('img', { name: 'Monthly signups' })).toHaveAttribute('src', 'blob:file')
    // The user's own upload is found where the worker put it in the sandbox.
    expect(await screen.findByRole('img', { name: 'old' })).toBeInTheDocument()
    expect(screen.getByTitle('nope.png was not shared to the chat')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /the data/ }))
    const viewer = await screen.findByRole('complementary', { name: 'File viewer' })
    expect(within(viewer).getByText('data.csv')).toBeInTheDocument()
    expect(await within(viewer).findByRole('grid', { name: 'data.csv' })).toBeInTheDocument()
    expect(within(viewer).getByRole('link', { name: 'Download data.csv' })).toBeInTheDocument()
  })

  it('says a named file is on its way while the reply is still being written', () => {
    renderReply('![chart](viz/chart.png)', [], true)
    expect(screen.getByTitle('viz/chart.png shows once the reply is saved')).toBeInTheDocument()
  })

  it('leaves web links and images as they were', () => {
    renderReply('[docs](https://example.com/docs)', [chart])
    expect(screen.getByRole('link', { name: 'docs' })).toHaveAttribute('href', 'https://example.com/docs')
  })
})

describe('File viewer', () => {
  it('shows CSV as a spreadsheet with column letters and row numbers', async () => {
    render(
      <FileViewerProvider>
        <AttachmentPreview attachment={data} />
        <FileViewerPanel />
      </FileViewerProvider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'data.csv' }))
    const grid = await screen.findByRole('grid', { name: 'data.csv' })
    expect(within(grid).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['A', 'B'])
    expect(within(grid).getAllByRole('gridcell').map(cell => cell.textContent)).toEqual(['a', 'b', '1', '2'])
    fireEvent.click(within(grid).getAllByRole('gridcell').at(-1)!)
    expect(screen.getByText('B2')).toBeInTheDocument()
    expect(screen.getByText(/2 rows · 2 columns/)).toBeInTheDocument()
    // Escape closes the panel and leaves the conversation as it was.
    fireEvent.keyDown(screen.getByRole('complementary', { name: 'File viewer' }), { key: 'Escape' })
    expect(screen.queryByRole('complementary', { name: 'File viewer' })).not.toBeInTheDocument()
  })

  it('runs HTML in a sandboxed frame and shows its source on demand', async () => {
    render(
      <FileViewerProvider>
        <AttachmentPreview attachment={page} />
        <FileViewerPanel />
      </FileViewerProvider>,
    )
    // The chat shows the page rendered, in a frame as locked down as the viewer's.
    expect(await screen.findByTitle('Preview of report.html')).toHaveAttribute('sandbox', 'allow-scripts')
    fireEvent.click(screen.getByRole('button', { name: 'Open report.html' }))
    const viewer = await screen.findByRole('complementary', { name: 'File viewer' })
    const frame = await within(viewer).findByTitle('report.html')
    // Scripts run, but in an opaque origin: no same-origin, forms or popups.
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts')
    expect(frame.getAttribute('srcdoc')).toContain('<h1>Quarterly report</h1>')
    fireEvent.click(within(viewer).getByRole('button', { name: 'Source' }))
    expect(within(viewer).queryByTitle('report.html')).not.toBeInTheDocument()
    expect(within(viewer).getByRole('button', { name: 'Preview' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('opens an image from the chat in the viewer', async () => {
    render(
      <FileViewerProvider>
        <AttachmentPreview attachment={chart} />
        <FileViewerPanel />
      </FileViewerProvider>,
    )
    fireEvent.click(await screen.findByTitle('Open chart.png'))
    const viewer = await screen.findByRole('complementary', { name: 'File viewer' })
    expect(await within(viewer).findByRole('img', { name: 'chart.png' })).toHaveAttribute('src', 'blob:file')
  })

  it('works when the browser blocks storage', () => {
    const blocked = () => {
      throw new DOMException('Blocked', 'SecurityError')
    }
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked })
    expect(() => render(<FileViewerProvider><FileViewerPanel /></FileViewerProvider>)).not.toThrow()
  })
})
