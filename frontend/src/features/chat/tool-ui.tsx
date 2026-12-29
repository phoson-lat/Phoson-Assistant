import { useMemo, useState } from 'react'
import { AlertTriangle, Check, ChevronRight, Loader2, Settings2, ShieldAlert, X } from 'lucide-react'

import { BrandLogo } from '@/components/brand-logo'
import { FileDiff } from '@/components/beui/file-diff'
import { shimmerTextStyle } from '@/components/thinking-indicator'
import { Button } from '@/components/ui/button'
import { ApiError, decideApproval } from '@/lib/api'
import { useServerIcons } from '@/lib/mcp-icons'
import { cn } from '@/lib/utils'
import { TextBlock } from './chat-ui'
import { ActionView, DataView } from './action-view'
import { AttachmentPreview } from './attachments'
import { fileEdit, type FileEdit } from './file-edit'
import { QuestionCard } from './question-card'
import { segmentParts, type ApprovalAsk, type ReplyPart, type ToolCall } from './reply-parts'
import { errorHeadline, exactNumbers, formatDurationMs, outputLines, parseArgs, parseCommandResult, toolBrand, toolDetail, toolGroupSummary, toolPresentation, toolServer } from './tool-labels'

const isCommandTool = (name: string) => name === 'sandbox_exec' || name === 'bash'

/*
 * Tool calls in the thread, ported from Phoson-Desktop's message.tsx: a quiet row per
 * call that expands to its output, consecutive calls folded into one summary line once
 * they are done, and a "preparing" row while the model is still writing a call.
 */

const PANEL = 'mt-1 max-h-72 overflow-auto rounded-lg border border-[var(--dashboard-border)] bg-[var(--phoson-surface-2)] px-3 py-2 font-mono text-[0.72rem] text-muted-foreground'

const ServerIcon = ({ src, size }: { src: string; size: number }) => (
  <img src={src} alt="" aria-hidden className="shrink-0 rounded-[3px] object-contain" style={{ width: size, height: size }} />
)

/** The server's own icon or the service's logo when the tool belongs to one, else what it does. */
function ToolGlyph({ name, icon: Icon, size = 12 }: { name: string; icon: ReturnType<typeof toolPresentation>['icon']; size?: number }) {
  const server = toolServer(name)
  const icons = useServerIcons(server !== undefined)
  if (server && icons[server]) return <ServerIcon src={icons[server]} size={size} />
  const brand = toolBrand(name)
  if (brand) return <BrandLogo id={brand} size={size} />
  return <Icon className="shrink-0 text-muted-foreground" style={{ width: size, height: size }} />
}

/** Command output like the CLI: first lines, then "+N more lines". */
function OutputLines({ text, tone }: { text: string; tone?: 'error' }) {
  const [all, setAll] = useState(false)
  const output = useMemo(() => outputLines(text), [text])
  if (output.all.length === 0) return null
  return (
    <>
      <pre className={cn('whitespace-pre-wrap break-words', tone === 'error' && 'text-danger')}>{(all ? output.all : output.preview).join('\n')}</pre>
      {output.hidden > 0 && (
        <button type="button" onClick={() => setAll(value => !value)} className="mt-1 font-mono text-[0.7rem] text-muted-foreground hover:text-foreground">
          {all ? 'Show less' : `… +${output.hidden} more ${output.hidden === 1 ? 'line' : 'lines'}`}
        </button>
      )}
    </>
  )
}

/** A result that is a JSON object or list, as most connected services answer. */
function parseData(text: string): object | null {
  if (!exactNumbers(text)) return null
  try {
    const value = JSON.parse(text) as unknown
    return value && typeof value === 'object' && Object.keys(value).length > 0 ? value : null
  } catch {
    return null
  }
}

function DataOutput({ data, raw, error }: { data: object; raw: string; error?: string }) {
  const [asText, setAsText] = useState(false)
  return (
    <div className={cn(PANEL, !asText && 'font-sans text-xs text-foreground')}>
      {asText ? <pre className="break-all whitespace-pre-wrap">{raw}</pre> : <DataView value={data} />}
      {error && <p className="mt-2 text-danger">{error}</p>}
      <button type="button" onClick={() => setAsText(value => !value)} className="mt-2 font-mono text-[0.7rem] text-muted-foreground hover:text-foreground">
        {asText ? 'Show formatted' : 'Show raw'}
      </button>
    </div>
  )
}

/** What a finished call produced: parsed command output when possible, else the raw text. */
function ToolOutput({ tool }: { tool: ToolCall }) {
  const command = parseCommandResult(tool.result, tool.resultTruncated)
  if (tool.error && !tool.result) {
    return (
      <div className={PANEL}>
        <OutputLines text={tool.error} tone="error" />
      </div>
    )
  }
  if (command) {
    const empty = !command.stdout.trim() && !command.stderr.trim()
    return (
      <div className={PANEL}>
        {command.stdout.trim() && <OutputLines text={command.stdout} />}
        {command.stderr.trim() && (
          <div className={cn(command.stdout.trim() && 'mt-2 border-t border-[var(--dashboard-border)] pt-2')}>
            <OutputLines text={command.stderr} tone="error" />
          </div>
        )}
        {empty && <p className="italic">No output.</p>}
        {(command.returncode !== undefined || command.timedOut || command.truncated) && (
          <p className="mt-2 text-[0.68rem]">
            {[command.returncode !== undefined && `exit ${command.returncode}`, command.timedOut && 'timed out', command.truncated && 'output truncated'].filter(Boolean).join(' · ')}
          </p>
        )}
        {tool.error && <p className="mt-2 text-danger">{tool.error}</p>}
      </div>
    )
  }
  if (!tool.result) return null
  const data = tool.resultTruncated ? null : parseData(tool.result)
  if (data) return <DataOutput data={data} raw={tool.result} error={tool.error} />
  return (
    <div className={PANEL}>
      <OutputLines text={tool.result} />
      {tool.resultTruncated && <p className="mt-1 text-[0.68rem] italic">Output shortened by the server.</p>}
      {tool.error && <p className="mt-2 text-danger">{tool.error}</p>}
    </div>
  )
}

/** One call: verb · detail · duration and a status icon; expands to its arguments and output. */
export function ToolRow({ tool }: { tool: ToolCall }) {
  // A file edit shows as its diff; a failed one, or one too large to show, as a row.
  const edit = useMemo(() => (tool.status === 'failed' ? null : fileEdit(tool)), [tool])
  return edit ? <FileEditRow tool={tool} edit={edit} /> : <PlainToolRow tool={tool} />
}

function FileEditRow({ tool, edit }: { tool: ToolCall; edit: FileEdit }) {
  const running = tool.status === 'running'
  return (
    <div className="my-1 px-2" title={tool.tool}>
      <FileDiff
        file={edit.path}
        lines={edit.lines}
        status={running ? 'streaming' : 'complete'}
        // Open while the agent writes it, and left open; folded when read back later.
        defaultOpen={running}
        collapseOnComplete={false}
        language={edit.language}
        copyText={edit.text}
        maxHeight={320}
        labels={{ applying: 'Writing the file', applied: tool.tool === 'write_file' ? 'File written' : 'File edited', copy: 'Copy content' }}
      />
    </div>
  )
}

function PlainToolRow({ tool }: { tool: ToolCall }) {
  const [open, setOpen] = useState(false)
  const { verb, icon: ToolIcon } = toolPresentation(tool.tool, tool.label)
  const detail = toolDetail(tool.tool, tool.args, tool.argsTruncated)
  const running = tool.status === 'running'
  const failed = tool.status === 'failed'
  const StatusIcon = running ? Loader2 : failed ? AlertTriangle : Check
  // The row already shows a complete command; other arguments (or a clipped command) show when expanded.
  const showArgs = Boolean(tool.args) && tool.args !== '{}' && !(isCommandTool(tool.tool) && detail && !detail.endsWith('…') && !tool.argsTruncated)
  const canOpen = !running && Boolean(tool.result || tool.error || showArgs)

  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => canOpen && setOpen(value => !value)}
        aria-expanded={canOpen ? open : undefined}
        title={tool.tool}
        className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs', canOpen ? 'dashboard-hover' : 'cursor-default')}
      >
        <ChevronRight className={cn('size-3 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90', !canOpen && 'opacity-0')} />
        <ToolGlyph name={tool.tool} icon={ToolIcon} />
        <span className="min-w-0 shrink-0 truncate" style={running ? shimmerTextStyle : undefined}>
          {verb}
        </span>
        {detail && (
          <span className="min-w-0 truncate font-mono text-[0.7rem] text-muted-foreground" title={detail}>
            · {detail}
          </span>
        )}
        {!running && tool.durationMs ? <span className="shrink-0 font-mono text-[0.7rem] text-muted-foreground">· {formatDurationMs(tool.durationMs)}</span> : null}
        <StatusIcon
          aria-label={running ? 'Running' : failed ? 'Failed' : 'Done'}
          className={cn('ml-auto size-3 shrink-0', running && 'animate-spin text-violet', tool.status === 'completed' && 'text-success', failed && 'text-danger')}
        />
      </button>
      {/* A failure reads without expanding: its first line under the row, like the CLI. */}
      {failed && tool.error && !open && (
        <p className="truncate pr-2 pl-[2.6rem] font-mono text-[0.7rem] text-danger" title={tool.error}>
          {errorHeadline(tool.error)}
        </p>
      )}
      {open && (
        <div className="pl-[1.6rem]">
          {showArgs && (
            <pre className={cn(PANEL, 'whitespace-pre-wrap break-all')}>
              {tool.args}
              {tool.argsTruncated && '…'}
            </pre>
          )}
          <ToolOutput tool={tool} />
        </div>
      )}
    </div>
  )
}

/** The model is still writing a tool call: shown until the call starts. */
export function ComposingRow({ tool }: { tool: ToolCall }) {
  const { verb, icon } = toolPresentation(tool.tool)
  return (
    <div className="my-1 flex items-center gap-2 px-2 py-1 text-xs" aria-live="polite" aria-busy title={tool.tool || undefined}>
      <Loader2 className="size-3 shrink-0 animate-spin text-violet" />
      <ToolGlyph name={tool.tool} icon={icon} />
      <span style={shimmerTextStyle}>{verb}</span>
      <span className="phoson-dots flex text-violet" aria-hidden>
        <span>.</span>
        <span>.</span>
        <span>.</span>
      </span>
    </div>
  )
}

/**
 * A run of consecutive calls. While any runs (or with a single call) each row shows;
 * once closed (text follows, or the reply ended) a summary header tops the rows.
 * Unlike Phoson-Desktop the rows stay visible by default so each call's detail
 * reads without a click; the header folds them.
 */
/**
 * A run of tool calls, folded by default: one line that counts the calls by tool as they
 * happen (bash ×1, then bash ×2) and names the one in progress. A click shows each call.
 */
export function ToolGroup({ tools }: { tools: ToolCall[] }) {
  const [open, setOpen] = useState(false)
  const summary = useMemo(() => toolGroupSummary(tools), [tools])
  const active = [...tools].reverse().find(tool => tool.status === 'running' || tool.status === 'composing')
  const settled = active === undefined
  // Folded is how a group is usually read, so the services it used show on its line.
  const icons = useServerIcons(tools.some(tool => toolServer(tool.tool) !== undefined))
  // One mark per service: its server's icon when it has one, else its logo.
  const marks = [...new Map(tools.flatMap(tool => {
    const server = toolServer(tool.tool)
    const src = server ? icons[server] : undefined
    const brand = toolBrand(tool.tool)
    if (src) return [[`icon:${server}`, <ServerIcon key={`icon:${server}`} src={src} size={12} />] as const]
    return brand ? [[brand, <BrandLogo key={brand} id={brand} size={12} />] as const] : []
  })).values()].slice(0, 4)
  const current = active ? toolPresentation(active.tool) : null
  const currentDetail = active && active.status === 'running' ? toolDetail(active.tool, active.args, active.argsTruncated) : ''
  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => setOpen(value => !value)}
        aria-expanded={open}
        aria-busy={!settled || undefined}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs dashboard-hover"
      >
        <ChevronRight className={cn('size-3 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
        {settled ? <Settings2 className="size-3 shrink-0 text-muted-foreground" /> : <Loader2 className="size-3 shrink-0 animate-spin text-violet" />}
        {marks}
        <span className="shrink-0">{settled ? `${summary.count} ${summary.count === 1 ? 'tool' : 'tools'} used` : 'Using tools'}</span>
        <span className="min-w-0 shrink truncate font-mono text-[0.7rem] text-muted-foreground">· {summary.names.join(', ')}</span>
        {current && (
          <span className="flex min-w-0 shrink-[2] items-center gap-1 text-muted-foreground" aria-live="polite">
            <span className="shrink-0">·</span>
            <span className="shrink-0" style={shimmerTextStyle}>{current.verb}</span>
            {currentDetail && <span className="min-w-0 truncate font-mono text-[0.7rem]">{currentDetail}</span>}
          </span>
        )}
        {summary.errors > 0 && (
          <span className="shrink-0 font-mono text-[0.7rem] text-danger">
            · ✗ {summary.errors} {summary.errors === 1 ? 'error' : 'errors'}
          </span>
        )}
        {settled && summary.totalMs > 0 && <span className="shrink-0 font-mono text-[0.7rem] text-muted-foreground">· {formatDurationMs(summary.totalMs)}</span>}
        {settled && (summary.errors > 0 ? <AlertTriangle className="ml-auto size-3 shrink-0 text-danger" /> : <Check className="ml-auto size-3 shrink-0 text-success" />)}
      </button>
      {open && (
        <div className="ml-3 border-l border-[var(--dashboard-border)] pl-1">
          {tools.map((tool, i) => (tool.status === 'composing' ? <ComposingRow key={`composing-${tool.index}-${i}`} tool={tool} /> : <ToolRow key={tool.callId || i} tool={tool} />))}
        </div>
      )}
    </div>
  )
}

/** A reply's parts in order: tool runs and text blocks, like Desktop's agent turn. */
/**
 * A tool call the run is paused on. Deciding resumes the run, which then runs the call
 * (approved) or tells the agent it was refused (rejected).
 */
function ApprovalCard({ approval }: { approval: ApprovalAsk }) {
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const [error, setError] = useState('')
  // Shown at once; the stream's decision event confirms it.
  const [decided, setDecided] = useState<'approved' | 'rejected' | null>(null)
  const status = approval.status === 'pending' ? (decided ?? 'pending') : approval.status
  const { verb, icon } = toolPresentation(approval.tool)
  // A sandbox command as root: always asked, whatever the tool's policy.
  const asRoot = parseArgs(approval.args, approval.argsTruncated)?.as_root === true

  async function decide(decision: 'approve' | 'reject') {
    setBusy(decision)
    setError('')
    try {
      await decideApproval(approval.id, decision)
      setDecided(decision === 'approve' ? 'approved' : 'rejected')
    } catch (failure) {
      setError(
        failure instanceof ApiError && failure.status === 409
          ? 'This request was already decided, or the run was stopped.'
          : failure instanceof Error ? failure.message : 'Could not send your decision.',
      )
    } finally {
      setBusy(null)
    }
  }

  return (
    <div
      role="group"
      aria-label="Approval request"
      className={cn(
        'my-2 rounded-[var(--radius)] border bg-[var(--phoson-surface)] p-3',
        status === 'pending' ? 'border-warning/40' : 'border-[var(--phoson-hairline)]',
      )}
    >
      <div className="flex items-start gap-2.5">
        <ShieldAlert className={cn('mt-0.5 size-4 shrink-0', status === 'pending' ? 'text-warning' : 'text-muted-foreground')} />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{status === 'pending' ? 'The agent wants your approval' : 'Approval'}</p>
          <p className="mt-1 flex min-w-0 items-center gap-1.5 text-[0.8125rem]">
            <ToolGlyph name={approval.tool} icon={icon} size={14} />
            <span className="first-letter:uppercase">{verb}</span>
            {asRoot && (
              <span className="rounded-full border border-danger/40 px-2 py-0.5 text-[0.65rem] font-medium text-danger">
                as root
              </span>
            )}
          </p>
          {asRoot && <p className="mt-1 text-xs text-muted-foreground">Runs with full control of the sandbox. Approve only if you expect it.</p>}
          <ActionView tool={approval.tool} args={approval.args} truncated={approval.argsTruncated} />
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {error && <p role="alert" className="mr-auto text-xs text-danger">{error}</p>}
        {status === 'pending' ? (
          <>
            <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void decide('reject')}>
              {busy === 'reject' ? <Loader2 className="animate-spin" /> : <X />}
              Reject
            </Button>
            <Button size="sm" disabled={busy !== null} onClick={() => void decide('approve')}>
              {busy === 'approve' ? <Loader2 className="animate-spin" /> : <Check />}
              Approve
            </Button>
          </>
        ) : (
          <p role="status" className={cn('flex items-center gap-1.5 text-xs', status === 'approved' ? 'text-success' : 'text-muted-foreground')}>
            {status === 'approved' ? <Check className="size-3.5" /> : <X className="size-3.5" />}
            {status === 'approved' ? 'You approved this' : 'You rejected this'}
          </p>
        )}
      </div>
    </div>
  )
}

/** Files the agent shared (images it looked at, files it sent), shown even when the group is closed. */
function SharedFiles({ tools }: { tools: ToolCall[] }) {
  const files = tools.flatMap(tool => tool.files ?? [])
  if (files.length === 0) return null
  return (
    <div aria-label="Files from the agent" className="my-2 flex flex-wrap items-start gap-2">
      {files.map(file => (
        <AttachmentPreview key={file.id} attachment={file} />
      ))}
    </div>
  )
}

export function ReplyParts({ parts, streaming = false }: { parts: ReplyPart[]; streaming?: boolean }) {
  const segments = segmentParts(parts)
  const last = parts.length - 1
  return (
    <>
      {segments.map(segment =>
        segment.kind === 'approval' ? (
          segment.approval.tool === 'ask_user' ? (
            <QuestionCard key={`approval-${segment.approval.id}`} approval={segment.approval} />
          ) : (
            <ApprovalCard key={`approval-${segment.approval.id}`} approval={segment.approval} />
          )
        ) : segment.kind === 'tools' ? (
          // Closed once text follows or the reply finished.
          <div key={`tools-${segment.index}`}>
            <ToolGroup tools={segment.tools} />
            <SharedFiles tools={segment.tools} />
          </div>
        ) : (
          // Only the block still arriving renders in streaming mode.
          <TextBlock key={`text-${segment.index}`} text={segment.text} streaming={streaming && segment.index === last} />
        ),
      )}
    </>
  )
}
