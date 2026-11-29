import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderAt } from '@/test/render'
import SettingsPage from './SettingsPage'

describe('SettingsPage', () => {
  it('opens the profile section by default', () => {
    renderAt('/settings', '/settings/:section?', <SettingsPage />)
    expect(screen.getByRole('heading', { name: 'Profile' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Profile' })).toHaveAttribute('aria-current', 'page')
  })

  it('switches the real theme from the appearance section', () => {
    renderAt('/settings/appearance', '/settings/:section?', <SettingsPage />)
    fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
    expect(document.documentElement).toHaveClass('light')
    expect(screen.getByRole('radio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true')
  })

  it('warns that pausing all agents is only a preview', () => {
    renderAt('/settings/autonomy', '/settings/:section?', <SettingsPage />)
    expect(screen.getByRole('switch', { name: 'Ask before sensitive actions' })).toBeDisabled()
    fireEvent.click(screen.getByRole('switch', { name: 'Pause all agents' }))
    expect(screen.getByRole('status')).toHaveTextContent(/does not stop anything/)
  })

  it('redirects unknown sections to the profile', () => {
    renderAt('/settings/nope', '/settings/:section?', <SettingsPage />)
    expect(screen.getByRole('heading', { name: 'Profile' })).toBeInTheDocument()
  })
})
