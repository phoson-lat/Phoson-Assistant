import { useMemo, useState } from 'react'
import { Bot, Check, ChevronDown, Clock3, MoreHorizontal, Plus, Search, Sparkles, X } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

type AgentStatus = 'Active' | 'Draft'
type Agent = { name: string; description: string; status: AgentStatus; updated: string; tasks: string }
type Filter = 'All agents' | AgentStatus

// Deliberately local sample content; this screen is not connected to a backend.
const exampleAgents: Agent[] = [
  { name: 'Customer support', description: 'Answers common questions and helps customers find the right solution.', status: 'Active', updated: '2 hours ago', tasks: '128 conversations' },
  { name: 'Content writer', description: 'Creates clear, on-brand copy for product pages, emails, and social posts.', status: 'Active', updated: 'Yesterday', tasks: '46 tasks completed' },
  { name: 'Research assistant', description: 'Turns broad questions into concise, well-organized research briefs.', status: 'Active', updated: '2 days ago', tasks: '32 reports created' },
  { name: 'Meeting notes', description: 'Summarizes discussions and turns decisions into actionable next steps.', status: 'Draft', updated: '1 week ago', tasks: 'Not published' },
]

const filters: Filter[] = ['All agents', 'Active', 'Draft']

function AgentCard({ agent, onMenu }: { agent: Agent; onMenu: () => void }) {
  return (
    <article className="group flex flex-col rounded-[var(--radius)] border border-[var(--phoson-hairline)] bg-[var(--phoson-surface)] p-4 transition-colors hover:border-[var(--dashboard-accent-border)]">
      <div className="flex items-start gap-3">
        <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)]">
          <Bot className={cn('size-4', agent.status === 'Active' ? 'text-violet-soft' : 'text-muted-foreground')} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-sm font-medium">{agent.name}</h3>
            <Badge>
              <span className={cn('size-1.5 rounded-full', agent.status === 'Active' ? 'bg-success' : 'bg-warning')} />
              {agent.status}
            </Badge>
          </div>
          <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted-foreground">{agent.description}</p>
        </div>
        <button
          type="button"
          onClick={onMenu}
          aria-label={`More options for ${agent.name}`}
          className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors dashboard-hover hover:text-foreground"
        >
          <MoreHorizontal className="size-4" />
        </button>
      </div>
      <div className="mt-4 flex items-center justify-between border-t border-[var(--phoson-hairline)] pt-3 text-[0.72rem] text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <Clock3 className="size-3.5" />
          Updated {agent.updated}
        </span>
        <span className="tabular-nums">{agent.tasks}</span>
      </div>
    </article>
  )
}

export default function AgentsPage() {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('All agents')
  const [notice, setNotice] = useState('')
  const agents = useMemo(
    () =>
      exampleAgents.filter(
        agent => agent.name.toLowerCase().includes(query.toLowerCase()) && (filter === 'All agents' || agent.status === filter),
      ),
    [query, filter],
  )

  return (
    <section className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-8 sm:py-10" aria-labelledby="page-title">
      <div className="phoson-text-in flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">
            Your workspace <span className="mx-1 opacity-40">·</span> {exampleAgents.length} agents
          </p>
          <h1 id="page-title" className="text-3xl font-semibold tracking-tight">
            Agents
          </h1>
          <p className="text-sm text-muted-foreground">Build, manage, and put your AI agents to work.</p>
        </div>
        <Button onClick={() => setNotice('Agent creation is a preview and is not connected to a backend.')}>
          <Plus />
          Create agent
        </Button>
      </div>

      <div className="mt-8 flex items-start gap-3 rounded-[var(--radius)] border border-[var(--phoson-hairline)] bg-[var(--phoson-surface-2)] p-4">
        <Sparkles className="mt-0.5 size-4 shrink-0 text-violet-soft" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">A little help goes a long way.</p>
          <p className="mt-0.5 text-[0.8125rem] text-muted-foreground">
            Agents are AI teammates that can take on repetitive tasks, so you can focus on what matters.
          </p>
        </div>
        <Button
          variant="link"
          size="sm"
          className="hidden h-auto px-0 text-violet-soft sm:inline-flex"
          onClick={() => setNotice('This is an example workspace. No agent data is connected.')}
        >
          Explore how it works
        </Button>
      </div>

      <div className="mt-10 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-base font-medium">Your agents</h2>
          <p className="text-[0.8125rem] text-muted-foreground">Manage your AI teammates in one place.</p>
        </div>
        <div className="flex gap-2">
          <label className="relative flex-1 sm:w-56 sm:flex-none">
            <span className="sr-only">Search agents</span>
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search agents..." className="h-8 pl-8 text-xs md:text-xs" />
          </label>
          <label className="relative">
            <span className="sr-only">Filter agents</span>
            <select
              value={filter}
              onChange={event => setFilter(event.target.value as Filter)}
              className="h-8 appearance-none rounded-md border border-input bg-transparent pl-3 pr-8 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
            >
              {filters.map(option => (
                <option key={option}>{option}</option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          </label>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="mt-4 flex items-center gap-2 rounded-[var(--radius)] border border-[var(--dashboard-accent-border)] bg-[var(--dashboard-active)] px-3 py-2 text-[0.8125rem]"
        >
          <Check className="size-3.5 shrink-0 text-violet-soft" />
          <span className="min-w-0 flex-1">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice('')}
            aria-label="Dismiss message"
            className="grid size-6 place-items-center rounded-md text-muted-foreground dashboard-hover hover:text-foreground"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}

      {agents.length > 0 ? (
        <div className="phoson-stagger mt-4 grid gap-3 md:grid-cols-2">
          {agents.map(agent => (
            <AgentCard key={agent.name} agent={agent} onMenu={() => setNotice(`${agent.name} is example data and cannot be edited.`)} />
          ))}
        </div>
      ) : (
        <div className="mt-4 flex min-h-48 flex-col items-center justify-center gap-1.5 rounded-[var(--radius)] border border-dashed border-[var(--phoson-hairline)] text-center">
          <Bot className="size-5 text-muted-foreground" />
          <p className="text-sm font-medium">No agents found</p>
          <p className="text-[0.8125rem] text-muted-foreground">Try a different search or status filter.</p>
        </div>
      )}

      <p className="mt-6 text-center text-xs text-muted-foreground">
        Showing sample agents <span className="mx-1 opacity-40">·</span> This is a frontend preview; changes are not saved.
      </p>
    </section>
  )
}
