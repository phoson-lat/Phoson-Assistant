import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderAt } from '@/test/render'
import IntegrationsPage from './IntegrationsPage'

describe('IntegrationsPage', () => {
  it('separates connected services from the catalog and filters the catalog', () => {
    renderAt('/integrations', '/integrations', <IntegrationsPage />)
    expect(screen.getByRole('heading', { name: 'GitHub' })).toBeInTheDocument()
    expect(screen.getAllByText('Connected', { selector: '[data-slot="badge"]' })).toHaveLength(4)
    fireEvent.click(screen.getByRole('radio', { name: 'Development' }))
    expect(screen.getByText('Linear')).toBeInTheDocument()
    expect(screen.queryByText('Notion')).not.toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'Connect' })[0])
    expect(screen.getByRole('status')).toHaveTextContent(/not connected to a backend/)
  })
})
