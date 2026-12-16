import { describe, expect, it } from 'vitest'

import { diffLines, fileEdit } from './file-edit'
import type { ToolCall } from './reply-parts'

const call = (tool: string, args: unknown, extra: Partial<ToolCall> = {}): ToolCall => ({ callId: 'c1', tool, status: 'completed', args: JSON.stringify(args), ...extra })

describe('file edits', () => {
  it('diffs lines by their longest common run', () => {
    expect(diffLines(['a', 'b', 'c'], ['a', 'x', 'c', 'd'])).toEqual([
      { type: 'context', content: 'a' },
      { type: 'removed', content: 'b' },
      { type: 'added', content: 'x' },
      { type: 'context', content: 'c' },
      { type: 'added', content: 'd' },
    ])
  })

  it('shows a written file as added lines in its language', () => {
    const edit = fileEdit(call('write_file', { path: 'src/app.py', content: 'import os\nprint(os.name)\n' }))
    expect(edit).toMatchObject({ path: 'src/app.py', language: 'python', text: 'import os\nprint(os.name)\n' })
    expect(edit?.lines).toEqual([
      { id: '0', type: 'added', newLine: 1, content: 'import os' },
      { id: '1', type: 'added', newLine: 2, content: 'print(os.name)' },
    ])
  })

  it('numbers a patch from the line it applied at', () => {
    const edit = fileEdit(call('patch_file', { path: 'a.ts', old_content: 'const a = 1\nconst b = 2', new_content: 'const a = 1\nconst b = 3' }, { result: 'Patched a.ts at line 10: 1 replacement(s)' }))
    expect(edit?.language).toBe('typescript')
    expect(edit?.lines).toEqual([
      { id: '0', type: 'context', oldLine: 10, newLine: 10, content: 'const a = 1' },
      { id: '1', type: 'removed', oldLine: 11, content: 'const b = 2' },
      { id: '2', type: 'added', newLine: 11, content: 'const b = 3' },
    ])
    // Still running, the line is not known yet: no numbers.
    expect(fileEdit(call('patch_file', { path: 'a.ts', old_content: 'x', new_content: 'y' }, { status: 'running' }))?.lines[0]).not.toHaveProperty('oldLine')
  })

  it('leaves other tools, clipped arguments and unknown languages out', () => {
    expect(fileEdit(call('bash', { command: 'ls' }))).toBeNull()
    expect(fileEdit(call('write_file', { path: 'a.txt', content: 'x' }, { argsTruncated: true }))).toBeNull()
    expect(fileEdit(call('write_file', { path: 'notes.weird', content: 'x' }))?.language).toBe('text')
  })
})
