import { useEffect, useRef, useState, type ComponentType } from 'react'
import { BookMarked, Bot, Box, Brain, ChevronRight, GitPullRequest, Globe, Lock, Plug, RefreshCw, Search, Settings2, ShieldCheck } from 'lucide-react'

import { IconTile, Notice, Page, PageHeader, Panel, Segmented, useNotice } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { listTools, setToolPolicy, type AgentTool, type ToolPolicy } from '@/lib/api'
import { cn } from '@/lib/utils'

/*
 * The tools agents can use and the user's rule for each: run it, ask first, or never.
 * "Ask" pauses the run until the user approves or rejects the call in the chat or the
 * task's activity.
 */

const groupMeta: Record<string, { icon: ComponentType<{ className?: string }>; hint: string }> = {
  Sandbox: { icon: Box, hint: 'Runs in an isolated sandbox, never directly on the host. Commands as root always ask first.' },
  Web: { icon: Globe, hint: 'Reads the public internet; private and internal addresses are refused.' },
  GitHub: { icon: GitPullRequest, hint: 'Acts as your GitHub App’s bot, only on repositories it is installed on. Verdicts always ask first.' },
  Agents: { icon: Bot, hint: 'Delegation: new tasks and new agents.' },
  Setup: { icon: Settings2, hint: 'Reads and changes your tasks, agents and background checks from the chat. Every change asks first.' },
  Skills: { icon: BookMarked, hint: 'Procedures you approve in Skills. Nothing uses a new one until you do.' },
  Memory: { icon: Brain, hint: 'Each agent’s persistent notes.' },
}
const fallbackGroup = { icon: Plug, hint: 'From a connected MCP server. It defines these names and descriptions.' }

// The server's group for a connected MCP server is "MCP · <name>".
const MCP_GROUP = 'MCP · '

/** A server names its tools get_clone_info; show them like the built-in ones. */
function toolLabel(tool: AgentTool) {
  if (!tool.group.startsWith(MCP_GROUP)) return tool.label
  const words = tool.label.replace(/[_.-]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

const policyOptions: { value: ToolPolicy; label: string; tone: string }[] = [
  { value: 'allow', label: 'Allow', tone: 'text-success' },
  { value: 'ask', label: 'Ask', tone: 'text-warning' },
  { value: 'deny', label: 'Deny', tone: 'text-danger' },
]

const policyName: Record<ToolPolicy, string> = { allow: 'Allow', ask: 'Ask', deny: 'Deny' }

function ToolRow({ tool, label, saving, onChange }: { tool: AgentTool; label: string; saving: boolean; onChange: (policy: ToolPolicy) => void }) {
  const [full, setFull] = useState(false)
  return (
    <li className="flex flex-col gap-2 px-4 py-2.5 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[0.8125rem] font-medium">{label}</span>
          {/* An MCP tool's full name only repeats the server and the label. */}
          {!tool.group.startsWith(MCP_GROUP) && <code className="text-[0.65rem] text-muted-foreground">{tool.name}</code>}
          {tool.locked && (
            <span className="flex items-center gap-1 text-[0.65rem] text-muted-foreground" title="Always requires approval">
              <Lock className="size-3" />
              Always asks
            </span>
          )}
          {saving && <RefreshCw aria-label="Saving" className="size-3 animate-spin text-muted-foreground" />}
        </div>
        <button type="button" onClick={() => setFull(value => !value)} aria-expanded={full} title={full ? 'Show less' : tool.description}
          className={cn('mt-0.5 w-full text-left text-xs text-muted-foreground', full ? 'whitespace-pre-line' : 'line-clamp-1')}>
          {tool.description}
        </button>
      </div>
      {tool.locked ? (
        <span className="self-start rounded-lg border border-[var(--phoson-hairline)] px-2.5 py-1 text-xs text-warning sm:self-auto">Ask</span>
      ) : (
        <Segmented<ToolPolicy> label={`Policy for ${label}`} value={tool.policy} onChange={onChange} options={policyOptions} size="xs" disabled={saving} />
      )}
    </li>
  )
}

function ToolGroup({ group, tools, shown, open, saving, onToggle, onChange, onChangeAll }: {
  group: string
  /** Every tool of the group, for its summary; `shown` are the ones that match the search. */
  tools: AgentTool[]
  shown: AgentTool[]
  open: boolean
  saving: Set<string>
  onToggle: () => void
  onChange: (tool: AgentTool, policy: ToolPolicy) => void
  onChangeAll: (policy: ToolPolicy) => void
}) {
  const [confirming, setConfirming] = useState(false)
  const meta = groupMeta[group] ?? fallbackGroup
  const mcp = group.startsWith(MCP_GROUP)
  const title = mcp ? group.slice(MCP_GROUP.length) : group
  const free = tools.filter(tool => !tool.locked)
  // read_file and read-file both read "Read file": those keep the name the server gave.
  const label = (tool: AgentTool) => (tools.some(other => other !== tool && toolLabel(other) === toolLabel(tool)) ? tool.label : toolLabel(tool))
  // Nothing is selected when the group's tools differ.
  const common = free.every(tool => tool.policy === free[0]?.policy) ? free[0]?.policy : undefined
  // Nobody has reviewed a connected server's tools, so allowing all of them is confirmed.
  const changeAll = (policy: ToolPolicy) => {
    const confirm = mcp && policy === 'allow' && free.some(tool => tool.policy !== 'allow')
    setConfirming(confirm)
    if (!confirm) onChangeAll(policy)
  }
  return (
    <Panel className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-w-0 flex-1 basis-56 items-center gap-3 text-left">
          <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
          <IconTile icon={meta.icon} />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-x-2">
              <span role="heading" aria-level={2} className="text-sm font-medium">{title}</span>
              {mcp && <span data-slot="badge" className="py-0.5 text-[0.65rem]">MCP</span>}
              <span className="text-xs text-muted-foreground">{tools.length} {tools.length === 1 ? 'tool' : 'tools'}</span>
              {policyOptions.map(option => {
                const count = tools.filter(tool => tool.policy === option.value).length
                return count > 0 && <span key={option.value} className={cn('text-xs', option.tone)}>{count} {option.label.toLowerCase()}</span>
              })}
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{meta.hint}</span>
          </span>
        </button>
        {free.length > 1 && (
          <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            Set all {free.length}
            <Segmented<ToolPolicy> label={`Policy for all ${title} tools`} value={common as ToolPolicy} onChange={changeAll} options={policyOptions} size="xs" disabled={free.some(tool => saving.has(tool.name))} />
          </div>
        )}
      </div>
      {confirming && (
        <div role="group" aria-label={`Confirm allowing all ${title} tools`} className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--phoson-hairline)] px-4 py-2.5 text-xs">
          <span className="mr-auto text-muted-foreground">Allow all {free.length} {title} tools to run without asking? Some may change or delete data.</span>
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => { setConfirming(false); onChangeAll('allow') }}>
            Allow all
          </Button>
        </div>
      )}
      {open && (
        <ul className="divide-y divide-[var(--phoson-hairline)] border-t border-[var(--phoson-hairline)]">
          {shown.map(tool => (
            <ToolRow key={tool.name} tool={tool} label={label(tool)} saving={saving.has(tool.name)} onChange={policy => onChange(tool, policy)} />
          ))}
        </ul>
      )}
    </Panel>
  )
}

export default function ToolsPage() {
  const { notice, setNotice, clear } = useNotice()
  const [tools, setTools] = useState<AgentTool[]>([])
  const [load, setLoad] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [saving, setSaving] = useState<Set<string>>(new Set())
  const [opened, setOpened] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  // While searching, groups with a match start open; these are the ones closed by hand.
  const [closed, setClosed] = useState<Set<string>>(new Set())
  // A group-wide save stops once the page is left: signing out, or changing connections.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let current = true
    setLoad('loading')
    listTools()
      .then(list => {
        if (!current) return
        setTools(list)
        setLoad('ready')
      })
      .catch(error => {
        if (!current) return
        setLoadError(error instanceof Error ? error.message : 'Could not load tools.')
        setLoad('error')
      })
    return () => {
      current = false
    }
  }, [reloadKey])

  const setBusy = (names: string[], busy: boolean) =>
    setSaving(current => {
      const next = new Set(current)
      for (const name of names) {
        if (busy) next.add(name)
        else next.delete(name)
      }
      return next
    })

  /** Saves one tool's policy, shown at once and restored if the server refuses it. */
  async function save(tool: AgentTool, policy: ToolPolicy) {
    setTools(list => list.map(item => (item.name === tool.name ? { ...item, policy } : item)))
    try {
      const saved = await setToolPolicy(tool.name, policy)
      setTools(list => list.map(item => (item.name === saved.name ? saved : item)))
      return saved
    } catch (error) {
      setTools(list => list.map(item => (item.name === tool.name ? { ...item, policy: tool.policy } : item)))
      throw error
    }
  }

  async function changePolicy(tool: AgentTool, policy: ToolPolicy) {
    setBusy([tool.name], true)
    try {
      const saved = await save(tool, policy)
      setNotice(`${toolLabel(tool)}: ${policyName[saved.policy]}. Applies from the next step any agent takes.`)
    } catch (error) {
      setNotice(error instanceof Error ? `Could not save: ${error.message}` : 'Could not save the policy.')
    } finally {
      setBusy([tool.name], false)
    }
  }

  async function changeGroup(group: string, policy: ToolPolicy) {
    const targets = tools.filter(tool => tool.group === group && !tool.locked && tool.policy !== policy)
    if (targets.length === 0) return
    const names = targets.map(tool => tool.name)
    const name = group.replace(MCP_GROUP, '')
    // All held from the start, so none can be changed by hand and then overwritten.
    setBusy(names, true)
    let done = 0
    try {
      // One at a time: the server serializes these writes anyway.
      for (const tool of targets) {
        if (!mounted.current) return
        await save(tool, policy)
        done += 1
      }
      setNotice(`${name}: ${done} set to ${policyName[policy]}. Applies from the next step any agent takes.`)
    } catch {
      setNotice(`Could not save every ${name} tool: ${done} of ${targets.length} changed. Check the list below.`)
      // A lost reply may hide a saved change, so show what the server has.
      await listTools().then(setTools, () => {})
    } finally {
      setBusy(names, false)
    }
  }

  const toggle = (group: string) => {
    const flip = (current: Set<string>) => {
      const next = new Set(current)
      if (!next.delete(group)) next.add(group)
      return next
    }
    if (query.trim()) setClosed(flip)
    else setOpened(flip)
  }

  const count = (policy: ToolPolicy) => tools.filter(tool => tool.policy === policy).length
  const groups = [...new Set(tools.map(tool => tool.group))]
  const search = query.trim().toLowerCase()
  const matches = (tool: AgentTool) => !search || [tool.name, toolLabel(tool), tool.group, tool.description].some(text => text.toLowerCase().includes(search))
  const visible = groups.filter(group => tools.some(tool => tool.group === group && matches(tool)))

  return (
    <Page labelledBy="page-title">
      <PageHeader
        eyebrow={
          load === 'ready' ? (
            <>
              {tools.length} tools <span className="mx-1 opacity-40">·</span> {count('allow')} allowed <span className="mx-1 opacity-40">·</span> {count('ask')} ask{' '}
              <span className="mx-1 opacity-40">·</span> {count('deny')} denied
            </>
          ) : (
            'Tools'
          )
        }
        title="Tools"
        subtitle="What agents can do, and when they must ask you first."
      />

      <Panel muted className="mt-8 p-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-violet-soft" />
          <div className="min-w-0 flex-1 text-[0.8125rem]">
            <p className="font-medium">Checked before every tool call, for every agent</p>
            <p className="mt-0.5 text-muted-foreground">
              <span className="text-success">Allow</span> runs immediately. <span className="text-warning">Ask</span> pauses the agent until you approve or reject the call in the chat
              or the task’s activity. <span className="text-danger">Deny</span> takes the tool away from agents.
            </p>
          </div>
        </div>
      </Panel>

      <Notice message={notice} onDismiss={clear} className="mt-6" />

      {load === 'loading' && (
        <Panel className="mt-8 flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
          <RefreshCw className="size-4 animate-spin" />
          Loading tools…
        </Panel>
      )}
      {load === 'error' && (
        <Panel className="mt-8 flex min-h-40 flex-col items-center justify-center gap-2 text-center">
          <p role="alert" className="text-sm text-danger">{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => setReloadKey(key => key + 1)}>
            Try again
          </Button>
        </Panel>
      )}
      {load === 'ready' && (
        <>
          <label className="relative mt-8 block">
            <span className="sr-only">Search tools</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" value={query} onChange={event => { setQuery(event.target.value); setClosed(new Set()) }} placeholder="Search tools" className="h-9 pl-9 text-sm" />
          </label>
          <div className="mt-3 space-y-3">
            {visible.map(group => {
              const all = tools.filter(tool => tool.group === group)
              return (
                <ToolGroup key={group} group={group} tools={all} shown={all.filter(matches)} open={search ? !closed.has(group) : opened.has(group)} saving={saving}
                  onToggle={() => toggle(group)} onChange={(tool, policy) => void changePolicy(tool, policy)} onChangeAll={policy => void changeGroup(group, policy)} />
              )
            })}
            {visible.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No tool matches “{query.trim()}”.</p>}
          </div>
        </>
      )}
    </Page>
  )
}
