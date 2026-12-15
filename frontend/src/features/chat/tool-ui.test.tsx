import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ReplyParts } from './tool-ui'
import type { ApprovalAsk } from './reply-parts'

const ask = (args: Record<string, unknown>): ApprovalAsk => ({ id: 1, tool: 'bash', callId: 'c1', args: JSON.stringify(args), status: 'pending' })

describe('ApprovalCard', () => {
  it('warns that a command runs as root', () => {
    render(<ReplyParts parts={[{ kind: 'approval', approval: ask({ command: 'chown -R phos .', as_root: true }) }]} />)
    const card = screen.getByRole('group', { name: 'Approval request' })
    expect(within(card).getByText('as root')).toBeInTheDocument()
    expect(within(card).getByText('chown -R phos .')).toBeInTheDocument()
    expect(within(card).getByText(/full control of the sandbox/)).toBeInTheDocument()
  })

  it('shows plain commands without the root warning', () => {
    render(<ReplyParts parts={[{ kind: 'approval', approval: ask({ command: 'ls' }) }]} />)
    expect(screen.queryByText('as root')).not.toBeInTheDocument()
  })
})
