import { useMemo, type ReactNode } from 'react'
import { ExternalLink } from 'lucide-react'

import { FileDiff } from '@/components/beui/file-diff'
import { cn } from '@/lib/utils'
import { fileEdit } from './file-edit'
import { approvalDetails, parseArgs, sentence, shellLine } from './tool-labels'

/*
 * What a tool call will do, laid out for its kind: a command, a file change, a GitHub
 * comment or review, a message. The user consents to what is on screen, so every
 * argument is shown, verbatim: nothing is rendered as Markdown, and what a layout does
 * not know about is listed below it.
 */

const BLOCK = 'rounded-md border border-[var(--dashboard-border)] bg-[var(--phoson-surface-2)] px-2.5 py-2'
/** Objects nested deeper than this are shown as JSON. */
const MAX_DEPTH = 3
const SHORT = 60

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
const isBlank = (value: unknown) => value === '' || value === null || value === undefined

/** Any JSON value as readable text, lists and labelled fields. */
export function DataView({ value, depth = 0 }: { value: unknown; depth?: number }): ReactNode {
  if (isBlank(value)) return <span className="text-muted-foreground italic">empty</span>
  if (typeof value !== 'object') return <span className="break-words whitespace-pre-wrap">{String(value)}</span>
  if (depth >= MAX_DEPTH) return <pre className="font-mono text-[0.7rem] break-all whitespace-pre-wrap">{JSON.stringify(value, null, 2)}</pre>
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-muted-foreground italic">none</span>
    return (
      <ul className="space-y-1">
        {value.map((item, i) => (
          <li key={i} className={cn(isRecord(item) ? BLOCK : 'ml-4 list-disc')}>
            <DataView value={item} depth={depth + 1} />
          </li>
        ))}
      </ul>
    )
  }
  return <Fields entries={Object.entries(value as object)} depth={depth + 1} />
}

function Fields({ entries, depth = 0 }: { entries: [string, unknown][]; depth?: number }) {
  if (entries.length === 0) return null
  return (
    <dl className="space-y-1.5">
      {entries.map(([key, value]) => {
        // A short value reads beside its label; anything longer goes under it.
        const beside = typeof value !== 'object' && String(value).length <= SHORT && !String(value).includes('\n')
        return (
          <div key={key} className={cn(beside && 'flex flex-wrap items-baseline gap-x-2')}>
            <dt className="text-muted-foreground">{sentence(key)}</dt>
            <dd className={cn('min-w-0', !beside && 'mt-0.5')}>
              <DataView value={value} depth={depth} />
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

const Text = ({ children }: { children: string }) => <p className={cn(BLOCK, 'break-words whitespace-pre-wrap')}>{children}</p>

type Layout = { body: ReactNode; shown: string[] }

function command(args: Record<string, unknown>): Layout | null {
  const value = args.command
  if (typeof value !== 'string' && !Array.isArray(value)) return null
  return {
    body: <pre className={cn(BLOCK, 'font-mono text-[0.72rem] break-all whitespace-pre-wrap')}><span aria-hidden className="text-muted-foreground select-none">$ </span><code>{Array.isArray(value) ? shellLine(value) : value}</code></pre>,
    shown: ['command', 'as_root'],
  }
}

function fileChange(tool: string, raw: string): Layout | null {
  const edit = fileEdit({ callId: '', tool, status: 'completed', args: raw })
  if (!edit) return null
  return {
    body: <FileDiff file={edit.path} lines={edit.lines} status="complete" defaultOpen collapseOnComplete={false} language={edit.language} copyText={edit.text} maxHeight={260} labels={{ applying: 'Change', applied: tool === 'write_file' ? 'File to write' : 'Change to make', copy: 'Copy content' }} />,
    shown: tool === 'write_file' ? ['path', 'content'] : ['path', 'old_content', 'new_content'],
  }
}

const VERDICTS: Record<string, [string, string]> = {
  approve: ['Approve', 'border-success/40 text-success'],
  request_changes: ['Request changes', 'border-danger/40 text-danger'],
}

const REPOSITORY = /^[\w.-]+\/[\w.-]+$/

function github(args: Record<string, unknown>): Layout | null {
  const { repository, number, verdict, body, comments } = args
  if (typeof repository !== 'string' || !REPOSITORY.test(repository)) return null
  const shown = ['repository']
  const where = typeof number === 'number' ? `${repository}#${number}` : repository
  if (typeof number === 'number') shown.push('number')
  const href = `https://github.com/${repository}${typeof number === 'number' ? `/pull/${number}` : ''}`
  const [verdictText, verdictTone] = typeof verdict === 'string' ? (VERDICTS[verdict] ?? [verdict, '']) : ['', '']
  if (verdictText) shown.push('verdict')
  if (typeof body === 'string') shown.push('body')
  const inline = Array.isArray(comments) && comments.every(isRecord) ? comments : null
  if (inline) shown.push('comments')
  return {
    body: (
      <div className="space-y-2">
        <p className="flex flex-wrap items-center gap-2">
          <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-[0.72rem] underline underline-offset-2">
            {where}
            <ExternalLink className="size-3" />
          </a>
          {verdictText && <span className={cn('rounded-full border border-[var(--phoson-hairline)] px-2 py-0.5 text-[0.65rem] font-medium', verdictTone)}>{verdictText}</span>}
        </p>
        {typeof body === 'string' && body && <Text>{body}</Text>}
        {inline && inline.length > 0 && (
          <ul aria-label="Comments on lines" className="space-y-1.5">
            {inline.map(({ path, line, body: note, ...rest }, i) => (
              <li key={i} className={BLOCK}>
                <p className="font-mono text-[0.68rem] break-all text-muted-foreground">
                  {String(path ?? '')}
                  {line !== undefined && `:${String(line)}`}
                </p>
                <p className="mt-1 break-words whitespace-pre-wrap">{typeof note === 'string' ? note : JSON.stringify(note)}</p>
                <Fields entries={Object.entries(rest)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    ),
    shown,
  }
}

/** An email or chat message, from any connected service that names its fields the usual way. */
function message(args: Record<string, unknown>): Layout | null {
  const addressed = ['to', 'cc', 'bcc', 'recipient', 'recipients', 'channel', 'subject'].filter(key => !isBlank(args[key]))
  const content = ['body', 'text', 'message'].find(key => typeof args[key] === 'string' && args[key])
  if (!content || addressed.length === 0) return null
  return {
    body: (
      <div className={cn(BLOCK, 'space-y-1')}>
        {addressed.map(key => {
          const value = args[key]
          return (
            <p key={key} className="break-words">
              <span className="text-muted-foreground">{sentence(key)}: </span>
              {Array.isArray(value) ? value.map(String).join(', ') : typeof value === 'object' ? JSON.stringify(value) : String(value)}
            </p>
          )
        })}
        <p className="border-t border-[var(--dashboard-border)] pt-2 break-words whitespace-pre-wrap">{args[content] as string}</p>
      </div>
    ),
    shown: [...addressed, content],
  }
}

function layoutFor(tool: string, raw: string, args: Record<string, unknown>): Layout | null {
  if (tool === 'bash' || tool === 'sandbox_exec') return command(args)
  if (tool === 'write_file' || tool === 'patch_file') return fileChange(tool, raw)
  if (tool.startsWith('github_')) return github(args)
  return message(args)
}

export function ActionView({ tool, args, truncated }: { tool: string; args?: string; truncated?: boolean }) {
  const parsed = useMemo(() => parseArgs(args, truncated), [args, truncated])
  // A clipped call cannot be parsed: its text is shown as it came.
  if (!parsed) {
    const details = approvalDetails(tool, args, truncated)
    return (
      <div aria-label="What it will do" tabIndex={0} className="mt-2 max-h-72 space-y-2 overflow-y-auto text-xs">
        {(details.length > 0 ? details.map(item => item.text) : args ? [args] : []).map((text, i) => (
          <pre key={i} className={cn(BLOCK, 'font-mono text-[0.72rem] break-all whitespace-pre-wrap')}>{text}</pre>
        ))}
      </div>
    )
  }
  const layout = layoutFor(tool, args as string, parsed)
  const rest = Object.entries(parsed).filter(([key, value]) => !layout?.shown.includes(key) && key !== 'as_root' && !isBlank(value))
  if (!layout && rest.length === 0) return null
  return (
    <div aria-label="What it will do" tabIndex={0} className="mt-2 max-h-80 space-y-2 overflow-y-auto text-xs">
      {layout?.body}
      <Fields entries={rest.map(([key, value]) => [key === '_preview' ? 'Start of the call (too long to show whole)' : key, value])} />
    </div>
  )
}
