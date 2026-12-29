import { describe, expect, it } from 'vitest'

import { toolName } from './tool-labels'

describe('toolName', () => {
  it('reads a tool id as words, naming its server', () => {
    expect(toolName('mcp_linear_list_issues')).toBe('Linear: list issues')
    expect(toolName('github_pull_request')).toBe('GitHub pull request')
    expect(toolName('sandbox_exec')).toBe('command')
    expect(toolName('web_fetch')).toBe('web fetch')
  })
})
