import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import AgentsPage from './AgentsPage'

describe('AgentsPage', () => {
  it('shows example agents and clearly identifies the preview', () => {
    render(<MemoryRouter><AgentsPage /></MemoryRouter>)
    expect(screen.getByRole('heading', { name: 'Agents' })).toBeInTheDocument()
    expect(screen.getByText('Customer support')).toBeInTheDocument()
    expect(screen.getByText(/frontend preview; changes are not saved/i)).toBeInTheDocument()
  })

  it('filters agents by search and status', () => {
    render(<MemoryRouter><AgentsPage /></MemoryRouter>)
    fireEvent.change(screen.getByRole('textbox', { name: 'Search agents' }), { target: { value: 'meeting' } })
    expect(screen.getByText('Meeting notes')).toBeInTheDocument()
    expect(screen.queryByText('Customer support')).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Filter agents'), { target: { value: 'Active' } })
    expect(screen.getByText('No agents found')).toBeInTheDocument()
  })

  it('explains that create is a preview action', () => {
    render(<MemoryRouter><AgentsPage /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Create agent' }))
    expect(screen.getByRole('status')).toHaveTextContent(/not connected to a backend/i)
  })
})
