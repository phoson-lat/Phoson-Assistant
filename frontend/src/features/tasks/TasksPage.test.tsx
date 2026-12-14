import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderAt } from '@/test/render'
import TasksPage from './TasksPage'

describe('TasksPage', () => {
  it('filters tasks by state group', () => {
    renderAt('/tasks', '/tasks', <TasksPage />)
    expect(screen.getByText('Morning brief')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'Finished' }))
    expect(screen.queryByText('Morning brief')).not.toBeInTheDocument()
    expect(screen.getByText('Weekly metrics report')).toBeInTheDocument()
  })

  it('expands a task to show executions and preview-only actions', () => {
    renderAt('/tasks', '/tasks', <TasksPage />)
    fireEvent.click(screen.getByRole('button', { name: /Weekly metrics report/ }))
    expect(screen.getByText('Postgres integration timed out (retry 2 of 2)')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(screen.getByRole('status')).toHaveTextContent(/was not changed/)
  })
})
