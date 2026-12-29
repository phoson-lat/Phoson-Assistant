import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { Lock } from 'lucide-react'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getGitHub, listGitHubRepositories, type GitHubFilter, type GitHubRepository } from '@/lib/api'
import { ErrorText } from '@/components/ui/error-text'
import { Spinner } from '@/components/ui/spinner'

/*
 * The filters of a task woken by GitHub: which repositories it watches and which pull
 * requests get through. The agent judges what passes against its instructions.
 */

export const DEFAULT_GITHUB_FILTER: GitHubFilter = {
  repositories: [],
  base_branches: [],
  labels: [],
  ignore_authors: [],
  include_drafts: false,
  ignore_bots: true,
  mentions: true,
}

const splitList = (text: string) => text.split(',').map(item => item.trim()).filter(Boolean)

type Load = { state: 'loading' } | { state: 'ready'; slug: string; repositories: GitHubRepository[]; failed: string[] } | { state: 'no-app' } | { state: 'error'; message: string }

/** The repositories the app can reach, across its active installations. */
function useGitHubRepositories() {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  useEffect(() => {
    const controller = new AbortController()
    getGitHub(controller.signal)
      .then(async status => {
        const installations = status.installations.filter(item => !item.suspended)
        if (!status.app || installations.length === 0) return setLoad({ state: 'no-app' })
        // One account that fails must not hide the repositories of the others.
        const results = await Promise.allSettled(installations.map(item => listGitHubRepositories(item.id, controller.signal)))
        if (controller.signal.aborted) return
        const failures = results.filter(result => result.status === 'rejected')
        if (failures.length === results.length) throw failures[0].reason
        const repositories = results.flatMap(result => (result.status === 'fulfilled' ? result.value : [])).sort((a, b) => a.full_name.localeCompare(b.full_name))
        const failed = installations.filter((_, i) => results[i].status === 'rejected').map(item => item.account_login)
        setLoad({ state: 'ready', slug: status.app.slug, repositories, failed })
      })
      .catch(error => {
        if (!controller.signal.aborted) setLoad({ state: 'error', message: error instanceof Error ? error.message : 'Could not load GitHub.' })
      })
    return () => controller.abort()
  }, [])
  return load
}

function ListField({ id, label, hint, value, onChange }: { id: string; label: string; hint: string; value: string[]; onChange: (value: string[]) => void }) {
  // Kept as typed so commas and spaces stay while editing; parsed on every change.
  const [text, setText] = useState(value.join(', '))
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <Input
        id={id}
        value={text}
        onChange={event => {
          setText(event.target.value)
          onChange(splitList(event.target.value))
        }}
        placeholder={hint}
        className="h-8 text-xs"
      />
    </div>
  )
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-xs">
      <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} className="size-3.5 accent-[var(--violet)]" />
      {label}
    </label>
  )
}

export function GitHubTriggerFields({ value, onChange }: { value: GitHubFilter; onChange: (value: GitHubFilter) => void }) {
  const load = useGitHubRepositories()
  const set = (patch: Partial<GitHubFilter>) => onChange({ ...value, ...patch })
  const selected = new Set(value.repositories.map(name => name.toLowerCase()))
  const toggleRepository = (name: string) =>
    set({ repositories: selected.has(name.toLowerCase()) ? value.repositories.filter(item => item.toLowerCase() !== name.toLowerCase()) : [...value.repositories, name] })

  if (load.state === 'loading') {
    return (
      <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
        <Spinner /> Loading your repositories…
      </p>
    )
  }
  if (load.state === 'no-app') {
    return (
      <p className="text-xs text-muted-foreground">
        Connect the GitHub App and install it on your repositories first, in{' '}
        <Link to="/integrations" className="text-violet-soft underline underline-offset-2 hover:text-violet">
          Integrations
        </Link>
        .
      </p>
    )
  }
  if (load.state === 'error') {
    return (
      <ErrorText>
        {load.message}
      </ErrorText>
    )
  }
  // Repositories saved on the task that the app no longer reaches still show, so they can be removed.
  const known = new Set(load.repositories.map(repository => repository.full_name.toLowerCase()))
  const unloaded = (name: string) => load.failed.some(account => name.toLowerCase().startsWith(`${account.toLowerCase()}/`))
  const missing = value.repositories.filter(name => !known.has(name.toLowerCase()))
  return (
    <div className="space-y-3">
      <fieldset className="space-y-1.5">
        <legend className="text-xs font-medium">Repositories</legend>
        <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-hairline p-2">
          {load.repositories.length === 0 && missing.length === 0 && <p className="text-xs text-muted-foreground">The app is not installed on any repository yet.</p>}
          {load.repositories.map(repository => (
            <label key={repository.full_name} className="flex items-center gap-2 font-mono text-xs">
              <input type="checkbox" checked={selected.has(repository.full_name.toLowerCase())} onChange={() => toggleRepository(repository.full_name)} className="size-3.5 accent-[var(--violet)]" />
              {repository.full_name}
              {repository.private && <Lock aria-label="Private" className="size-3 text-muted-foreground" />}
            </label>
          ))}
          {missing.map(name => (
            <label key={name} className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
              <input type="checkbox" checked onChange={() => toggleRepository(name)} className="size-3.5 accent-[var(--violet)]" />
              {name} <span className="font-sans">({unloaded(name) ? 'could not be checked' : 'no longer reachable'})</span>
            </label>
          ))}
        </div>
        {load.failed.length > 0 && (
          <p role="status" className="text-xs text-warning">
            Could not load the repositories of {load.failed.join(', ')}. The ones already picked are kept.
          </p>
        )}
      </fieldset>
      <p className="text-xs text-muted-foreground">
        Wakes on pull requests that open, reopen, leave draft or get new commits, in the repositories above.
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        <ListField id="github-branches" label="Base branches" hint="Any branch" value={value.base_branches} onChange={base_branches => set({ base_branches })} />
        <ListField id="github-labels" label="With any of these labels" hint="Any labels" value={value.labels} onChange={labels => set({ labels })} />
        <ListField id="github-authors" label="Ignore authors" hint="e.g. release-bot" value={value.ignore_authors} onChange={ignore_authors => set({ ignore_authors })} />
      </div>
      <div className="space-y-1.5">
        <Toggle label="Include draft pull requests" checked={value.include_drafts} onChange={include_drafts => set({ include_drafts })} />
        <Toggle label="Ignore pull requests opened by bots" checked={value.ignore_bots} onChange={ignore_bots => set({ ignore_bots })} />
        <Toggle label={`Answer comments that mention @${load.slug}`} checked={value.mentions} onChange={mentions => set({ mentions })} />
      </div>
    </div>
  )
}

/** A one-line summary of the filters, e.g. "GitHub · octo/api, octo/web". */
export function githubTriggerLabel(filter: GitHubFilter | null | undefined) {
  const repositories = filter?.repositories ?? []
  if (repositories.length === 0) return 'GitHub'
  const shown = repositories.slice(0, 2).join(', ')
  return `GitHub · ${shown}${repositories.length > 2 ? ` +${repositories.length - 2}` : ''}`
}
