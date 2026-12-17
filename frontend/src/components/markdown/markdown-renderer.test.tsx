import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ThemeProvider } from 'next-themes'
import { describe, expect, it } from 'vitest'

import { MarkdownRenderer } from './markdown-renderer'

const renderMarkdown = (content: string, streaming = false) =>
  render(
    <ThemeProvider attribute="class" defaultTheme="dark">
      <MarkdownRenderer content={content} streaming={streaming} />
    </ThemeProvider>,
  )

describe('MarkdownRenderer', () => {
  it('renders GitHub-flavored Markdown', () => {
    const { container } = renderMarkdown('# Plan\n\n**Bold** and ~~old~~ and `npm test`.\n\n| Day | Task |\n| --- | --- |\n| Mon | Review |\n\n- [x] Done\n- [ ] Todo')
    expect(screen.getByRole('heading', { level: 1, name: 'Plan' })).toBeInTheDocument()
    expect(screen.getByText('Bold').tagName).toBe('STRONG')
    expect(screen.getByText('old').tagName).toBe('DEL')
    expect(screen.getByText('npm test').tagName).toBe('CODE')
    expect(within(screen.getByRole('table')).getByRole('cell', { name: 'Review' })).toBeInTheDocument()
    const boxes = container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')
    expect([...boxes].map(box => box.checked)).toEqual([true, false])
  })

  it('strips scripts, event handlers, inline styles and javascript: links from model HTML', () => {
    const { container: page } = renderMarkdown(
      'Hi <script>alert(1)</script><img src=x onerror="alert(2)"> <div style="position:fixed;inset:0">overlay</div> [click](javascript:alert(3)) <a href="https://example.com" onclick="alert(4)">site</a>',
    )
    // Only the rendered reply: the theme provider in this wrapper adds its own script.
    const container = page.querySelector('.prose-chat')!
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('[onerror], [onclick]')).toBeNull()
    expect(container.querySelector('[style*="fixed"]')).toBeNull()
    expect(screen.getByText('overlay')).toBeInTheDocument()
    const links = [...container.querySelectorAll('a')].map(link => link.getAttribute('href') ?? '')
    expect(links.some(href => href.startsWith('javascript:'))).toBe(false)
    expect(screen.getByRole('link', { name: 'site' })).toHaveAttribute('rel', 'noopener noreferrer')
  })

  it('loads KaTeX when a reply has math and renders inline and display formulas', async () => {
    const { container } = renderMarkdown('Euler: $e^{i\\pi} + 1 = 0$\n\n$$\n\\int_0^1 x\\,dx\n$$')
    await waitFor(() => expect(container.querySelectorAll('.katex').length).toBe(2), { timeout: 5000 })
    expect(container.querySelector('.katex-display')).not.toBeNull()
  })

  it('shows fenced code with its language and a copy button, then highlights it', async () => {
    const { container } = renderMarkdown('```python\nprint("hi")\n```')
    expect(screen.getByText('python')).toBeInTheDocument()
    expect(container.querySelector('[data-state="complete"]')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeInTheDocument()
    // Highlighted tokens carry their light and dark colors.
    await waitFor(() => expect(container.querySelector('[style*="--agent-code-light"]')).not.toBeNull(), { timeout: 5000 })
  })

  it('shows code still streaming as being written', () => {
    const { container } = renderMarkdown('```js\nconst a = 1\n```', true)
    expect(container.querySelector('[data-state="streaming"]')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('const a = 1')).toBeInTheDocument()
  })

  it('previews HTML fences in a sandbox without same-origin access', () => {
    const { container } = renderMarkdown('```html\n<button>Hi</button>\n```')
    const frame = container.querySelector('iframe')!
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(screen.getByRole('button', { name: 'Open HTML artifact' })).toBeInTheDocument()
  })

  it('shows a building state for diagrams that are still streaming', () => {
    renderMarkdown('```mermaid\ngraph TD; A-->B\n```', true)
    expect(screen.getByText(/Building diagram/)).toBeInTheDocument()
  })

  it('waits for a click before loading remote images', () => {
    renderMarkdown('![chart](https://tracker.example/pixel.png?data=secret)')
    expect(document.querySelector('img')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Load image from tracker\.example/ }))
    const image = document.querySelector('img')!
    expect(image).toHaveAttribute('src', 'https://tracker.example/pixel.png?data=secret')
    expect(image).toHaveAttribute('referrerpolicy', 'no-referrer')
  })
})
