import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SidebarUpdate } from './sidebar-update'

const info = { current: '1.0.0', latest: '1.1.0', update_available: true, release_url: null, notes: null }

vi.mock('@/lib/use-version-check', () => ({ useVersionCheck: () => ({ versionInfo: info }) }))

function Where() {
  return <output>{useLocation().search}</output>
}

const show = (rail = false) =>
  render(
    <MemoryRouter initialEntries={['/chat']}>
      <SidebarUpdate rail={rail} />
      <Where />
    </MemoryRouter>,
  )

describe('the update notice', () => {
  afterEach(() => localStorage.clear())

  it('opens the section where the update is done', () => {
    show()
    fireEvent.click(screen.getByRole('button', { name: 'View update' }))
    expect(screen.getByText('?settings=about')).toBeInTheDocument()
  })

  it('stays dismissed for that version, keeping the icon on the rail', () => {
    show().unmount()
    const first = show()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notice' }))
    expect(screen.queryByText(/is available/)).not.toBeInTheDocument()
    first.unmount()
    show().unmount()
    expect(localStorage.getItem('phoson.update.dismissed')).toBe('1.1.0')
    show(true)
    expect(screen.getByRole('button', { name: 'Update to 1.1.0' })).toBeInTheDocument()
  })
})
