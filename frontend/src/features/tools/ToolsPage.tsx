import { useEffect, useState, type ComponentType } from 'react'
import { Bot, Box, Brain, GitPullRequest, Globe, Lock, Plug, RefreshCw, ShieldCheck } from 'lucide-react'

import { IconTile, Notice, Page, PageHeader, Panel, Segmented, useNotice } from '@/components/page'
import { Button } from '@/components/ui/button'
import { listTools, setToolPolicy, type AgentTool, type ToolPolicy } from '@/lib/api'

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
  Memory: { icon: Brain, hint: 'Each agent’s persistent notes.' },
}
const fallbackGroup = { icon: Plug, hint: 'Tools provided by connected services.' }

const policyOptions: { value: ToolPolicy; label: string; tone: string }[] = [
  { value: 'allow', label: 'Allow', tone: 'text-success' },
  { value: 'ask', label: 'Ask', tone: 'text-warning' },
  { value: 'deny', label: 'Deny', tone: 'text-danger' },
]

const policyName: Record<ToolPolicy, string> = { allow: 'Allow', ask: 'Ask', deny: 'Deny' }

function ToolRow({ tool, saving, onChange }: { tool: AgentTool; saving: boolean; onChange: (policy: ToolPolicy) => void }) {
  return (
    <li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[0.8125rem] font-medium">{tool.label}</span>
          <code className="text-[0.65rem] text-muted-foreground">{tool.name}</code>
          {tool.locked && (
            <span className="flex items-center gap-1 text-[0.65rem] text-muted-foreground" title="Always requires approval">
              <Lock className="size-3" />
              Always asks
            </span>
          )}
          {saving && <RefreshCw aria-label="Saving" className="size-3 animate-spin text-muted-foreground" />}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">{tool.description}</p>
      </div>
      {tool.locked ? (
        <span className="self-start rounded-lg border border-[var(--phoson-hairline)] px-2.5 py-1 text-xs text-warning sm:self-auto">Ask</span>
      ) : (
        <Segmented<ToolPolicy> label={`Policy for ${tool.label}`} value={tool.policy} onChange={onChange} options={policyOptions} size="xs" disabled={saving} />
      )}
    </li>
  )
}

export default function ToolsPage() {
  const { notice, setNotice, clear } = useNotice()
  const [tools, setTools] = useState<AgentTool[]>([])
  const [load, setLoad] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [saving, setSaving] = useState<Set<string>>(new Set())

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

  async function changePolicy(tool: AgentTool, policy: ToolPolicy) {
    // Shown at once; restored if the server refuses it.
    setTools(list => list.map(item => (item.name === tool.name ? { ...item, policy } : item)))
    setSaving(current => new Set(current).add(tool.name))
    try {
      const saved = await setToolPolicy(tool.name, policy)
      setTools(list => list.map(item => (item.name === saved.name ? saved : item)))
      setNotice(`${tool.label}: ${policyName[saved.policy]}. Applies from the next step any agent takes.`)
    } catch (error) {
      setTools(list => list.map(item => (item.name === tool.name ? { ...item, policy: tool.policy } : item)))
      setNotice(error instanceof Error ? `Could not save: ${error.message}` : 'Could not save the policy.')
    } finally {
      setSaving(current => {
        const next = new Set(current)
        next.delete(tool.name)
        return next
      })
    }
  }

  const count = (policy: ToolPolicy) => tools.filter(tool => tool.policy === policy).length
  const groups = [...new Set(tools.map(tool => tool.group))]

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
        <div className="mt-8 space-y-4">
          {groups.map(group => {
            const meta = groupMeta[group] ?? fallbackGroup
            return (
              <Panel key={group} className="overflow-hidden">
                <div className="flex items-center gap-3 border-b border-[var(--phoson-hairline)] px-4 py-3">
                  <IconTile icon={meta.icon} />
                  <div>
                    <h2 className="text-sm font-medium">{group}</h2>
                    <p className="text-xs text-muted-foreground">{meta.hint}</p>
                  </div>
                </div>
                <ul className="divide-y divide-[var(--phoson-hairline)]">
                  {tools
                    .filter(tool => tool.group === group)
                    .map(tool => (
                      <ToolRow key={tool.name} tool={tool} saving={saving.has(tool.name)} onChange={policy => void changePolicy(tool, policy)} />
                    ))}
                </ul>
              </Panel>
            )
          })}
        </div>
      )}
    </Page>
  )
}
