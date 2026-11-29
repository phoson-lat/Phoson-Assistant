import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import OnboardingPage from './OnboardingPage'

describe('onboarding preview', () => {
  it('lets people skip directly to the agent preview', () => {
    render(<MemoryRouter><OnboardingPage /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'Continue to agent preview' })).toHaveAttribute('href', '/agents')
  })

  it('validates profile fields, supports back navigation, and makes no completion claim', () => {
    render(<MemoryRouter><OnboardingPage /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a name')
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Alex' } })
    fireEvent.change(screen.getByLabelText('Email address'), { target: { value: 'alex@example.com' } })
    fireEvent.click(screen.getByRole('button', { name: /continue/i }))
    expect(screen.getByRole('heading', { name: 'Review your profile' })).toBeInTheDocument()
    expect(screen.getByText(/Setup is not complete/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /back/i }))
    expect(screen.getByLabelText('Name')).toHaveValue('Alex')
  })
})
