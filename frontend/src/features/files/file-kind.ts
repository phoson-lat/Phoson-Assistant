import type { Attachment } from '@/lib/api'
import { languageId } from '@/lib/highlighter'

/* How the file viewer shows a file, from its type and name. */

export type FileKind = 'image' | 'video' | 'audio' | 'pdf' | 'html' | 'markdown' | 'sheet' | 'code' | 'other'

const TEXT_TYPES = /^(text\/|application\/(json|xml|javascript|x-javascript|x-yaml|yaml|toml|x-sh|x-python|sql|graphql|x-tex|ld\+json))/
const TEXT_EXTENSIONS = new Set([
  'txt', 'log', 'csv', 'tsv', 'json', 'jsonl', 'ndjson', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env', 'sql',
  'py', 'ipynb', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'vue', 'svelte', 'sh', 'bash', 'zsh', 'ps1',
  'rs', 'go', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'swift', 'rb', 'php', 'lua', 'r', 'tex', 'diff', 'patch',
  'graphql', 'gql', 'dockerfile', 'makefile', 'svg',
])
// Extensions whose highlighter names differ.
const LANGUAGE_OF: Record<string, string> = {
  py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', yml: 'yaml', sh: 'bash', zsh: 'bash',
  rs: 'rust', kt: 'kotlin', h: 'c', hpp: 'cpp', cc: 'cpp', cs: 'csharp', rb: 'ruby', md: 'markdown', htm: 'html', svg: 'xml',
  tex: 'latex', patch: 'diff', ps1: 'powershell', gql: 'graphql', jsonl: 'json', ndjson: 'json', ipynb: 'json', cfg: 'ini', conf: 'ini',
}

export function extensionOf(filename: string) {
  const name = filename.toLowerCase()
  if (name === 'dockerfile' || name === 'makefile') return name
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1) : ''
}

export function fileKind(file: Pick<Attachment, 'filename' | 'mime_type'>): FileKind {
  const type = file.mime_type.toLowerCase()
  const extension = extensionOf(file.filename)
  if (extension === 'html' || extension === 'htm' || type === 'text/html') return 'html'
  if (extension === 'md' || extension === 'markdown' || type === 'text/markdown') return 'markdown'
  if (['csv', 'tsv', 'xlsx'].includes(extension) || type === 'text/csv' || type === 'text/tab-separated-values'
    || type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return 'sheet'
  // SVG is code: shown as an image it could run scripts on this origin.
  if (extension === 'svg' || type === 'image/svg+xml') return 'code'
  if (/^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(type)) return 'image'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  if (type === 'application/pdf' || extension === 'pdf') return 'pdf'
  if (TEXT_TYPES.test(type) || TEXT_EXTENSIONS.has(extension)) return 'code'
  return 'other'
}

/** The highlighter's language for a file, 'text' when it has none. */
export function fileLanguage(filename: string) {
  const extension = extensionOf(filename)
  return languageId(LANGUAGE_OF[extension] ?? extension)
}
