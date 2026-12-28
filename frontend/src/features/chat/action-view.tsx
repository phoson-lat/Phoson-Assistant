import { useMemo, useState, type ReactNode } from 'react'
import { ExternalLink } from 'lucide-react'

import { FileDiff } from '@/components/beui/file-diff'
import { cn } from '@/lib/utils'
import { fileEdit } from './file-edit'
import { approvalDetails, exactNumbers, parseArgs, sentence, shellLine } from './tool-labels'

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

/** Strings that would otherwise read as another type, or as nothing at all. */
const AMBIGUOUS = /^(true|false|null|\s+)$/

const Note = ({ children }: { children: string }) => <span className="text-muted-foreground italic">{children}</span>

/** Any JSON value as readable text, lists and labelled fields. `depth` counts the objects and lists around it. */
export function DataView({ value, depth = 0 }: { value: unknown; depth?: number }): ReactNode {
  if (value === null || value === undefined) return <Note>null</Note>
  if (value === '') return <Note>empty</Note>
  if (typeof value === 'string') return <span className="break-words whitespace-pre-wrap">{AMBIGUOUS.test(value) ? JSON.stringify(value) : value}</span>
  if (typeof value !== 'object') return <span className="font-mono">{String(value)}</span>
  if (depth >= MAX_DEPTH) return <pre className="font-mono text-[0.7rem] break-all whitespace-pre-wrap">{JSON.stringify(value, null, 2)}</pre>
  if (Array.isArray(value)) {
    if (value.length === 0) return <Note>none</Note>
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
  return <Fields entries={Object.entries(value)} depth={depth} />
}

function Fields({ entries, depth = 0 }: { entries: [string, unknown][]; depth?: number }) {
  if (entries.length === 0) return null
  const labels = entries.map(([key]) => sentence(key))
  return (
    <dl className="space-y-1.5">
      {entries.map(([key, value], i) => {
        // A short value reads beside its label; anything longer goes under it.
        const beside = typeof value !== 'object' && String(value).length <= SHORT && !String(value).includes('\n')
        // Nested keys, and keys that would read alike, are shown as written.
        const exact = depth > 0 || labels.indexOf(labels[i]) !== labels.lastIndexOf(labels[i])
        return (
          <div key={key} className={cn(beside && 'flex flex-wrap items-baseline gap-x-2')}>
            <dt className="text-muted-foreground">{exact ? key : labels[i]}</dt>
            <dd className={cn('min-w-0', !beside && 'mt-0.5')}>
              <DataView value={value} depth={depth + 1} />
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
    shown: ['command'],
  }
}

function fileChange(tool: string, raw: string): Layout | null {
  const edit = fileEdit({ callId: '', tool, status: 'completed', args: raw })
  if (!edit) return null
  // The diff compares lines, so a newline added or dropped at the very end needs saying.
  const { old_content: before, new_content: after } = parseArgs(raw, false) ?? {}
  const newline = tool === 'patch_file' && typeof before === 'string' && typeof after === 'string' && before.endsWith('\n') !== after.endsWith('\n')
  const note = newline ? `The change ${(after as string).endsWith('\n') ? 'adds' : 'removes'} a newline at the end.` : ''
  const diff = <FileDiff file={edit.path} lines={edit.lines} status="complete" defaultOpen collapseOnComplete={false} language={edit.language} copyText={edit.text} maxHeight={260} labels={{ applying: 'Change', applied: tool === 'write_file' ? 'File to write' : 'Change to make', copy: 'Copy content' }} />
  return {
    body: note ? <div>{diff}<p className="mt-1 text-warning">{note}</p></div> : diff,
    shown: tool === 'write_file' ? ['path', 'content'] : ['path', 'old_content', 'new_content'],
  }
}

const VERDICTS: Record<string, [string, string]> = {
  approve: ['Approve', 'border-success/40 text-success'],
  request_changes: ['Request changes', 'border-danger/40 text-danger'],
}

const plain = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value))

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
                  {plain(path ?? '')}
                  {line !== undefined && `:${plain(line)}`}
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
          // Recipients given as objects keep their fields.
          const flat = typeof value === 'string' || (Array.isArray(value) && value.every(item => typeof item === 'string'))
          return (
            <div key={key} className="break-words">
              <span className="text-muted-foreground">{sentence(key)}: </span>
              {flat ? [value].flat().join(', ') : <DataView value={value} />}
            </div>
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
  // Numbers the browser would round are only faithful as text.
  const parsed = useMemo(() => (args && exactNumbers(args) ? parseArgs(args, truncated) : null), [args, truncated])
  const [exact, setExact] = useState(false)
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
  // The card's "as root" badge stands for that argument only when it is true on a command.
  const badged = (key: string, value: unknown) => key === 'as_root' && value === true && (tool === 'bash' || tool === 'sandbox_exec')
  const rest = Object.entries(parsed).filter(([key, value]) => !layout?.shown.includes(key) && !badged(key, value))
  if (!layout && rest.length === 0) return null
  return (
    <div aria-label="What it will do" tabIndex={0} className="mt-2 max-h-80 space-y-2 overflow-y-auto text-xs">
      {layout?.body}
      <Fields entries={rest.map(([key, value]) => [key === '_preview' ? 'Start of the call (too long to show whole)' : key, value])} />
      <button type="button" onClick={() => setExact(value => !value)} className="font-mono text-[0.7rem] text-muted-foreground hover:text-foreground">
        {exact ? 'Hide exact arguments' : 'Show exact arguments'}
      </button>
      {exact && <pre className={cn(BLOCK, 'font-mono text-[0.72rem] break-all whitespace-pre-wrap')}>{args}</pre>}
    </div>
  )
}
