import { describe, expect, it } from 'vitest'

import { toolDetail, toolPresentation } from './tool-labels'

describe('tool labels', () => {
  it('shows GitHub calls by repository and pull request', () => {
    expect(toolPresentation('github_review').verb).toBe('posting a review')
    expect(toolDetail('github_review', JSON.stringify({ repository: 'octo/api', number: 5, body: 'x' }), false)).toBe('octo/api#5')
    expect(toolDetail('github_file', JSON.stringify({ repository: 'octo/api', path: 'src/app.py' }), false)).toBe('octo/api · src/app.py')
  })
})
