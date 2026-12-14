import { useEffect, useMemo, useState, type ComponentType } from 'react'
import { Box, Brain, Globe, Lock, Plug, Search, Send, ShieldCheck } from 'lucide-react'

import { IconTile, Notice, Page, PageHeader, Panel, PreviewFootnote, SectionTitle, Segmented, useNotice } from '@/components/page'
import { Input } from '@/components/ui/input'
import { ApiError, listTools, patchToolPolicy } from '@/lib/api'
import { useSession } from '@/lib/session'
import { tools as sampleTools, type Policy, type Tool, type ToolGroup } from '@/lib/sample-data'
import { cn } from '@/lib/utils'

const groups: { id: ToolGroup; icon: ComponentType<{ className?: string }>; hint: string }[] = [
  { id: 'Sandbox', icon: Box, hint: 'Runs in an isolated Docker worker, never directly on the host.' },
  { id: 'Web', icon: Globe, hint: 'Public web access through the browser worker.' },
  { id: 'Communication', icon: Send, hint: 'Messages that leave the assistant.' },
  { id: 'Memory', icon: Brain, hint: 'Shared and per-agent memory.' },
  { id: 'Integrations', icon: Plug, hint: 'Tools provided by connected third-party services.' },
]

const policyOptions: { value: Policy; label: string; tone: string }[] = [
  { value: 'allow', label: 'Allow', tone: 'text-success' },
  { value: 'ask', label: 'Ask', tone: 'text-warning' },
  { value: 'deny', label: 'Deny', tone: 'text-danger' },
]

const sandboxLimits = [
  { label: 'CPU', value: '1 core' },
  { label: 'Memory', value: '512 MB' },
  { label: 'Network', value: 'Allowlist only' },
  { label: 'Timeout', value: '5 min' },
]

function ToolRow({ tool, onChange }: { tool: Tool; onChange: (policy: Policy) => void }) {
  return (
    <li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[0.8125rem] font-medium">{tool.name}</span>
          {tool.source && (
            <span data-slot="badge" className="py-0.5 text-[0.65rem]">
              {tool.source}
            </span>
          )}
          {tool.locked && (
            <span className="flex items-center gap-1 text-[0.65rem] text-muted-foreground" title="Always requires approval">
              <Lock className="size-3" />
              Always asks
            </span>
          )}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">{tool.description}</p>
      </div>
      {tool.locked ? (
        <span className="self-start rounded-lg border border-[var(--phoson-hairline)] px-2.5 py-1 text-xs text-warning sm:self-auto">Ask</span>
      ) : (
        <Segmented<Policy> label={`Policy for ${tool.name}`} value={tool.policy} onChange={onChange} options={policyOptions} size="xs" />
      )}
    </li>
  )
}

export default function ToolsPage() {
  const { user } = useSession()
  const live = Boolean(user)
  const { notice, setNotice, clear } = useNotice()
  const [tools, setTools] = useState<Tool[]>(live ? [] : sampleTools)
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (!user) return
    let alive = true
    listTools()
      .then(list => {
        if (alive) setTools(list as unknown as Tool[])
      })
      .catch((caught: unknown) => {
        if (alive) setNotice(caught instanceof ApiError ? caught.message : 'Could not load tool policies.')
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(user)])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return q ? tools.filter(tool => `${tool.name} ${tool.description} ${tool.source ?? ''}`.toLowerCase().includes(q)) : tools
  }, [tools, query])

  const setPolicy = (id: string, policy: Policy) => {
    setTools(list => list.map(tool => (tool.id === id ? { ...tool, policy } : tool)))
    if (!live) {
      setNotice('Policy changed for this session only; it is not saved in the preview.')
      return
    }
    void patchToolPolicy(id, policy)
      .then(saved => {
        setTools(list => list.map(tool => (tool.id === id ? { ...tool, policy: saved.policy } : tool)))
        setNotice('Policy saved.')
      })
      .catch((caught: unknown) => {
        setNotice(caught instanceof ApiError ? caught.message : 'Could not save the policy.')
      })
  }

  const counts = (policy: Policy) => tools.filter(tool => tool.policy === policy).length

  return (
    <Page labelledBy="page-title">
      <PageHeader
        eyebrow={
          <>
            {tools.length} tools <span className="mx-1 opacity-40">·</span> {counts('allow')} allowed <span className="mx-1 opacity-40">·</span> {counts('ask')} ask{' '}
            <span className="mx-1 opacity-40">·</span> {counts('deny')} denied
          </>
        }
        title="Tools"
        subtitle="What agents can do, and when they must ask you first."
      />

      <Panel muted className="mt-8 p-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-violet-soft" />
          <div className="min-w-0 flex-1 text-[0.8125rem]">
            <p className="font-medium">Policies are checked before every action</p>
            <p className="mt-0.5 text-muted-foreground">
              A model classifies each action's risk, and that classification can be wrong. These explicit policies always apply on top of it: <span className="text-success">Allow</span>{' '}
              runs immediately, <span className="text-warning">Ask</span> waits for your approval, <span className="text-danger">Deny</span> is blocked.
            </p>
          </div>
        </div>
      </Panel>

      <div className="mt-10">
        <SectionTitle title="Execution environment" hint="Commands and file changes run in a Docker sandbox worker." />
        <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          {sandboxLimits.map(limit => (
            <Panel key={limit.label} className="px-4 py-3">
              <div className="text-[0.72rem] text-muted-foreground">{limit.label}</div>
              <div className="mt-1 text-sm font-medium">{limit.value}</div>
            </Panel>
          ))}
        </div>
      </div>

      <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-base font-medium">Permissions</h2>
          <p className="text-[0.8125rem] text-muted-foreground">Applies to every agent unless an agent narrows it further.</p>
        </div>
        <label className="relative sm:w-56">
          <span className="sr-only">Search tools</span>
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search tools..." className="h-8 pl-8 text-xs md:text-xs" />
        </label>
      </div>

      <Notice message={notice} onDismiss={clear} className="mt-4" />

      <div className="mt-4 space-y-4">
        {groups.map(group => {
          const items = filtered.filter(tool => tool.group === group.id)
          if (items.length === 0) return null
          return (
            <Panel key={group.id} className="overflow-hidden">
              <div className="flex items-center gap-3 border-b border-[var(--phoson-hairline)] px-4 py-3">
                <IconTile icon={group.icon} />
                <div>
                  <h3 className="text-sm font-medium">{group.id}</h3>
                  <p className="text-xs text-muted-foreground">{group.hint}</p>
                </div>
              </div>
              <ul className={cn('divide-y divide-[var(--phoson-hairline)]')}>
                {items.map(tool => (
                  <ToolRow key={tool.id} tool={tool} onChange={policy => setPolicy(tool.id, policy)} />
                ))}
              </ul>
            </Panel>
          )
        })}
        {filtered.length === 0 && (
          <Panel className="flex min-h-32 items-center justify-center text-sm text-muted-foreground">No tools match “{query}”.</Panel>
        )}
      </div>

      {!live && <PreviewFootnote />}
    </Page>
  )
}
