import { fireEvent, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderAt } from '@/test/render'
import ToolsPage from './ToolsPage'

describe('ToolsPage', () => {
  it('changes a tool policy for the session and says it is not saved', () => {
    renderAt('/tools', '/tools', <ToolsPage />)
    const group = screen.getByRole('radiogroup', { name: 'Policy for Web search' })
    fireEvent.click(within(group).getByRole('radio', { name: 'Deny' }))
    expect(within(group).getByRole('radio', { name: 'Deny' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('status')).toHaveTextContent(/not saved/)
  })

  it('keeps locked tools on approval and supports search', () => {
    renderAt('/tools', '/tools', <ToolsPage />)
    expect(screen.queryByRole('radiogroup', { name: 'Policy for Make purchases' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Search tools' }), { target: { value: 'github' } })
    expect(screen.getByText('Merge pull requests')).toBeInTheDocument()
    expect(screen.queryByText('Web search')).not.toBeInTheDocument()
  })
})
