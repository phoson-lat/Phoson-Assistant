import type { FileDiffLine } from '@/components/beui/file-diff'
import { languageId } from '@/lib/highlighter'
import type { ToolCall } from './reply-parts'
import { parseArgs } from './tool-labels'

/*
 * The diff a write_file or patch_file call makes, for the chat to show it. A patch is
 * diffed from its old and new text; patch_file's result names the line it applied
 * at, which numbers the diff. A write shows the whole file as added (the previous
 * content is not known).
 */

export type FileEdit = { path: string; lines: FileDiffLine[]; language: string; text: string }

/** Past this many lines a side, a patch shows as removed then added instead of a line diff. */
const MAX_DIFF_LINES = 400

const splitLines = (text: string) => {
  const lines = text.split('\n')
  // A final newline ends the last line; it is not an empty line of its own.
  if (lines.length > 1 && lines.at(-1) === '') lines.pop()
  return lines
}

/** A line diff by longest common subsequence: context, removed and added lines in order. */
export function diffLines(before: string[], after: string[]): { type: 'context' | 'removed' | 'added'; content: string }[] {
  if (before.length > MAX_DIFF_LINES || after.length > MAX_DIFF_LINES) {
    return [...before.map(content => ({ type: 'removed' as const, content })), ...after.map(content => ({ type: 'added' as const, content }))]
  }
  const rows = before.length
  const cols = after.length
  // common[i][j]: the longest common subsequence of before[i:] and after[j:].
  const common = Array.from({ length: rows + 1 }, () => new Uint16Array(cols + 1))
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      common[i][j] = before[i] === after[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1])
    }
  }
  const out: { type: 'context' | 'removed' | 'added'; content: string }[] = []
  let i = 0
  let j = 0
  while (i < rows && j < cols) {
    if (before[i] === after[j]) {
      out.push({ type: 'context', content: before[i] })
      i += 1
      j += 1
    } else if (common[i + 1][j] >= common[i][j + 1]) {
      out.push({ type: 'removed', content: before[i] })
      i += 1
    } else {
      out.push({ type: 'added', content: after[j] })
      j += 1
    }
  }
  while (i < rows) out.push({ type: 'removed', content: before[i++] })
  while (j < cols) out.push({ type: 'added', content: after[j++] })
  return out
}

function extension(path: string) {
  const name = path.split('/').at(-1) ?? ''
  if (/^dockerfile$/i.test(name)) return 'dockerfile'
  if (/^makefile$/i.test(name)) return 'make'
  return name.includes('.') ? (name.split('.').at(-1) ?? '') : ''
}

/** The edit a write_file or patch_file call made, or null when it cannot be shown as a diff. */
export function fileEdit(tool: ToolCall): FileEdit | null {
  if (tool.tool !== 'write_file' && tool.tool !== 'patch_file') return null
  const args = parseArgs(tool.args, tool.argsTruncated)
  const path = typeof args?.path === 'string' ? args.path : ''
  if (!args || !path) return null
  const language = languageId(extension(path))
  if (tool.tool === 'write_file') {
    if (typeof args.content !== 'string') return null
    const lines = splitLines(args.content).map((content, index) => ({ id: String(index), type: 'added' as const, newLine: index + 1, content }))
    return { path, lines, language, text: args.content }
  }
  if (typeof args.old_content !== 'string' || typeof args.new_content !== 'string') return null
  const start = Number(/ at line (\d+)/.exec(tool.result ?? '')?.[1] ?? 0)
  let oldLine = start
  let newLine = start
  const lines = diffLines(splitLines(args.old_content), splitLines(args.new_content)).map((line, index) => {
    const numbered: FileDiffLine = { id: String(index), type: line.type, content: line.content }
    // Without the line the patch applied at, the gutters stay empty.
    if (start) {
      if (line.type !== 'added') numbered.oldLine = oldLine++
      if (line.type !== 'removed') numbered.newLine = newLine++
    }
    return numbered
  })
  return { path, lines, language, text: args.new_content }
}
