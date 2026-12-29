import type { LucideIcon } from 'lucide-react'
import { BookOpen, Bot, Clock, FileText, GitPullRequest, MessageSquare, MessageSquareCode, MessagesSquare, FolderTree, Globe, Image, MousePointerClick, ListPlus, MessageCircleQuestion, Paperclip, Pencil, Plug, Search, Settings2, Sparkles, SquareTerminal, Terminal, Video } from 'lucide-react'

/*
 * How tool calls read in the thread, ported from Phoson-Desktop's lib/tool-labels.ts
 * (same verbs, detail rules, duration format and group summary as the CLI).
 */

const VERBS: Record<string, { verb: string; icon: LucideIcon }> = {
  sandbox_exec: { verb: 'running command', icon: SquareTerminal },
  create_task: { verb: 'creating task', icon: ListPlus },
  create_agent: { verb: 'creating agent', icon: Bot },
  keep_note: { verb: 'noting', icon: BookOpen },
  close_note: { verb: 'closing a note', icon: BookOpen },
  read_memory: { verb: 'recalling', icon: BookOpen },
  update_memory: { verb: 'updating memory', icon: BookOpen },
  load_skill: { verb: 'reading a skill', icon: BookOpen },
  propose_skill: { verb: 'writing a skill', icon: Pencil },
  install_skill: { verb: 'copying a skill’s files', icon: Paperclip },
  import_skill: { verb: 'importing a skill', icon: Globe },
  view_setup: { verb: 'reading your setup', icon: Settings2 },
  update_task: { verb: 'editing a task', icon: Settings2 },
  update_agent: { verb: 'editing an agent', icon: Bot },
  update_background_checks: { verb: 'changing background checks', icon: Settings2 },
  set_connection_enabled: { verb: 'turning a connection on or off', icon: Plug },
  connect_service: { verb: 'preparing a connection link', icon: Plug },
  bash: { verb: 'running command', icon: Terminal },
  current_time: { verb: 'checking the time', icon: Clock },
  discover: { verb: 'looking for tools', icon: Search },
  web_search: { verb: 'searching the web', icon: Search },
  github_repositories: { verb: 'listing repositories', icon: FolderTree },
  github_pull_requests: { verb: 'listing pull requests', icon: GitPullRequest },
  github_pull_request: { verb: 'reading pull request', icon: GitPullRequest },
  github_file: { verb: 'reading repository file', icon: FileText },
  github_pr_discussion: { verb: 'reading the discussion', icon: MessagesSquare },
  github_comment: { verb: 'commenting on GitHub', icon: MessageSquare },
  github_review: { verb: 'posting a review', icon: MessageSquareCode },
  github_review_verdict: { verb: 'submitting a verdict', icon: GitPullRequest },
  web_fetch: { verb: 'fetching page', icon: Globe },
  ask_user: { verb: 'asking you', icon: MessageCircleQuestion },
  read_file: { verb: 'reading', icon: FileText },
  write_file: { verb: 'writing', icon: Pencil },
  patch_file: { verb: 'editing', icon: Pencil },
  list_dir: { verb: 'listing', icon: FolderTree },
  grep: { verb: 'searching files', icon: Search },
  glob: { verb: 'finding files', icon: Search },
  view_image: { verb: 'viewing image', icon: Image },
  send_file: { verb: 'sending file', icon: Paperclip },
  browser: { verb: 'browsing', icon: Globe },
  browser_interact: { verb: 'using the page', icon: MousePointerClick },
  browser_video: { verb: 'recording the browsing', icon: Video },
}

const MCP_NAME = /^mcp[_-]/i
// Connected servers' tools are named mcp_<server>_<tool>; server names have no underscores.
const SERVER_TOOL = /^mcp_([a-z0-9-]+)_(.+)$/

/** Server names with a logo in `brand-logos.ts`. */
const SERVER_BRANDS: Record<string, string> = {
  notion: 'notion',
  linear: 'linear',
  atlassian: 'atlassian',
  clickup: 'clickup',
  slack: 'slack',
  gmail: 'gmail',
  calendar: 'google-calendar',
  drive: 'google-drive',
  github: 'github',
  discord: 'discord',
  postgres: 'postgres',
}

/** The connected MCP server a tool belongs to. */
export const toolServer = (name: string): string | undefined => name.match(SERVER_TOOL)?.[1]

/** The brand whose logo stands for a tool, if it belongs to a known service. */
export function toolBrand(name: string): string | undefined {
  if (name.startsWith('github_')) return 'github'
  const [, server, tool] = name.match(SERVER_TOOL) ?? []
  // One Atlassian server holds both products; its tool names say which.
  if (server === 'atlassian') {
    if (/jira/i.test(tool)) return 'jira'
    if (/confluence/i.test(tool)) return 'confluence'
  }
  return SERVER_BRANDS[server]
}

/** snake_case, kebab-case or camelCase → readable words (Desktop's humanize). */
const humanize = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.\s]+/g, ' ')
    .trim()
    .toLowerCase() || name

/** The row's verb and icon. A server-provided label wins over the generic verb. */
export function toolPresentation(name: string, label?: string): { verb: string; icon: LucideIcon } {
  const known = VERBS[name]
  const mcp = MCP_NAME.test(name)
  const icon = known?.icon ?? (mcp ? Plug : Sparkles)
  if (label) return { verb: label, icon }
  if (known) return known
  if (!name) return { verb: 'preparing a tool call', icon }
  const [, server, tool] = name.match(SERVER_TOOL) ?? []
  if (server) return { verb: `using ${server}: ${humanize(tool)}`, icon }
  return { verb: mcp ? 'using MCP' : `using ${humanize(name)}`, icon }
}

/** Longest one-line detail (same as the CLI). */
const MAX_DETAIL = 72
const ARGS_PREVIEW_BUDGET = 80

const clip = (text: string) => {
  const oneLine = text.split(/\s+/).filter(Boolean).join(' ')
  return oneLine.length > MAX_DETAIL ? `${oneLine.slice(0, MAX_DETAIL)}…` : oneLine
}

const argText = (value: unknown): string => {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null || value === undefined) return ''
  try {
    return JSON.stringify(value) ?? ''
  } catch {
    return ''
  }
}

/** argv as a shell-like line: quote only the parts that need it. */
export const shellLine = (argv: unknown[]) => argv.map(part => (typeof part === 'string' && /^[\w@%+=:,./-]+$/.test(part) ? part : JSON.stringify(part))).join(' ')

/** Whether every number in a JSON text survives being read by the browser, which rounds past 15 to 17 digits. */
export function exactNumbers(json: string): boolean {
  const numbers = json.replace(/"(?:\\.|[^"\\])*"/g, '""').match(/-?\d+(\.\d+)?([eE][+-]?\d+)?/g) ?? []
  return numbers.every(text => {
    if (!Number.isFinite(Number(text))) return false
    if (!/[.eE]/.test(text)) return Number.isSafeInteger(Number(text))
    return text.split(/[eE]/)[0].replace(/[-.]/g, '').replace(/^0+/, '').length <= 15
  })
}

/**
 * Parsed tool arguments, or null. The server sends them as a JSON string capped at
 * 2000 characters; a truncated string is display text only and is never parsed.
 */
export function parseArgs(args: string | undefined, truncated: boolean | undefined): Record<string, unknown> | null {
  if (!args || truncated) return null
  try {
    const value = JSON.parse(args) as unknown
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** "What" the tool acts on: the command, a path, query or URL, else a key=value summary (CLI rules). */
export function toolDetail(name: string, args: string | undefined, truncated: boolean | undefined): string {
  const parsed = parseArgs(args, truncated)
  if (!parsed) return args ? clip(args) : ''
  if ((name === 'sandbox_exec' || name === 'bash') && parsed.command !== undefined) {
    return clip(Array.isArray(parsed.command) ? shellLine(parsed.command) : argText(parsed.command))
  }
  if (name === 'create_task' && typeof parsed.title === 'string' && parsed.title) return clip(parsed.title)
  if (name === 'create_agent' && typeof parsed.name === 'string' && parsed.name) return clip(parsed.name)
  if (name === 'update_memory' && typeof parsed.text === 'string') return clip(parsed.text)
  if (name.startsWith('github_') && typeof parsed.repository === 'string') {
    const where = typeof parsed.number === 'number' ? `${parsed.repository}#${parsed.number}` : parsed.repository
    return clip(typeof parsed.path === 'string' ? `${where} · ${parsed.path}` : where)
  }
  for (const key of ['path', 'query', 'url', 'pattern', 'name']) {
    const value = parsed[key]
    if (typeof value === 'string' && value) return value
  }
  const keys = Object.keys(parsed)
  if (keys.length === 0) return ''
  if (keys.length === 1) return clip(argText(parsed[keys[0]]))
  const parts: string[] = []
  let budget = 0
  for (const key of keys) {
    const part = `${key}=${argText(parsed[key])}`
    budget += part.length
    if (budget > ARGS_PREVIEW_BUDGET) {
      parts.push('…')
      break
    }
    parts.push(part)
  }
  return clip(parts.join(' '))
}

export const sentence = (key: string) => {
  // Text that is already a sentence is kept as written.
  if (key.includes(' ')) return key
  const words = humanize(key)
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** 850ms under a second, 1.2s under a minute, 2m05s after (same as the CLI). */
export function formatDurationMs(ms: number) {
  if (ms < 1000) return `${ms}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const total = Math.round(seconds)
  return `${Math.floor(total / 60)}m${String(total % 60).padStart(2, '0')}s`
}

/** First line of an error, clipped like the CLI's card. */
export function errorHeadline(error: string) {
  const first = error.split(/\r?\n/).find(line => line.trim()) ?? error
  return first.length > MAX_DETAIL ? `${first.slice(0, MAX_DETAIL)}…` : first
}

/** Output lines shown before "+N more lines" (= the CLI's _BASH_PREVIEW_LINES). */
export const PREVIEW_LINES = 6

/** Terminal escapes (OSC titles and colors, CSI/SGR). */
// eslint-disable-next-line no-control-regex
const TERMINAL_ESCAPES = /\x1b\][^\x1b\x07\n]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]/g

export function outputLines(text: string) {
  const clean = text.replace(TERMINAL_ESCAPES, '').trim()
  const all = clean ? clean.split(/\r?\n/) : []
  return { all, preview: all.slice(0, PREVIEW_LINES), hidden: Math.max(0, all.length - PREVIEW_LINES) }
}

export type CommandResult = { stdout: string; stderr: string; returncode?: number; timedOut: boolean; truncated: boolean }

/**
 * The sandbox's result ({stdout, stderr, returncode, ...}) when the text parses;
 * null for other tools, truncated results or anything unexpected.
 */
export function parseCommandResult(result: string | undefined, truncated: boolean | undefined): CommandResult | null {
  if (!result || truncated) return null
  try {
    const value = JSON.parse(result) as Record<string, unknown>
    if (!value || typeof value !== 'object' || (!('stdout' in value) && !('stderr' in value))) return null
    const code = value.returncode ?? value.return_code ?? value.exit_code
    return {
      stdout: typeof value.stdout === 'string' ? value.stdout : '',
      stderr: typeof value.stderr === 'string' ? value.stderr : '',
      returncode: typeof code === 'number' ? code : undefined,
      timedOut: value.timed_out === true || value.timeout === true,
      truncated: value.truncated === true || value.stdout_truncated === true || value.stderr_truncated === true,
    }
  } catch {
    return null
  }
}

/** A call's name as people read it: "Linear: list issues" for mcp_linear_list_issues. */
export function toolName(name: string): string {
  if (name === 'bash' || name === 'sandbox_exec') return 'command'
  const [, server, tool] = name.match(SERVER_TOOL) ?? []
  if (server) return `${sentence(server)}: ${humanize(tool)}`
  if (name.startsWith('github_')) return `GitHub ${humanize(name.slice(7))}`
  return humanize(name)
}

const SUMMARY_MAX_NAMES = 4

/** Summary of consecutive tool calls: "4 tools used · command ×3, web fetch ×1 · ✗ 1 error · 3.2s". */
export function toolGroupSummary(tools: { tool: string; status: string; durationMs?: number }[]) {
  const counts = new Map<string, number>()
  for (const tool of tools) counts.set(tool.tool, (counts.get(tool.tool) ?? 0) + 1)
  const entries = [...counts.entries()]
  const names = entries.slice(0, SUMMARY_MAX_NAMES).map(([name, count]) => `${toolName(name)} ×${count}`)
  if (entries.length > SUMMARY_MAX_NAMES) names.push('…')
  return {
    count: tools.length,
    names,
    errors: tools.filter(tool => tool.status === 'failed').length,
    totalMs: tools.reduce((sum, tool) => sum + (tool.durationMs ?? 0), 0),
  }
}
