import { describe, expect, it } from 'vitest'

import { toolBrand, toolDetail, toolPresentation } from './tool-labels'

describe('tool labels', () => {
  it('shows GitHub calls by repository and pull request', () => {
    expect(toolPresentation('github_review').verb).toBe('posting a review')
    expect(toolDetail('github_review', JSON.stringify({ repository: 'octo/api', number: 5, body: 'x' }), false)).toBe('octo/api#5')
    expect(toolDetail('github_file', JSON.stringify({ repository: 'octo/api', path: 'src/app.py' }), false)).toBe('octo/api · src/app.py')
  })
})

describe('toolBrand', () => {
  it('knows the service behind a tool', () => {
    expect(['mcp_linear_list_issues', 'mcp_calendar_list_events', 'github_review', 'mcp_clickup_get_task'].map(toolBrand)).toEqual(['linear', 'google-calendar', 'github', 'clickup'])
  })

  it('tells Jira from Confluence on the Atlassian server', () => {
    expect(['mcp_atlassian_getJiraIssue', 'mcp_atlassian_getConfluencePage', 'mcp_atlassian_search'].map(toolBrand)).toEqual(['jira', 'confluence', 'atlassian'])
  })

  it('leaves other tools with their own icon', () => {
    expect(['bash', 'mcp_myserver_lookup'].map(toolBrand)).toEqual([undefined, undefined])
  })
})
