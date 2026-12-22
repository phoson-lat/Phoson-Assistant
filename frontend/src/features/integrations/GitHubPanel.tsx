import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router'
import { AlertTriangle, ExternalLink, FolderGit2, Loader2, Lock, Plus, RefreshCw } from 'lucide-react'

import { BrandLogo } from '@/components/brand-logo'
import { StatusBadge } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  ApiError,
  completeGitHubManifest,
  disconnectGitHub,
  getGitHub,
  listGitHubRepositories,
  startGitHubManifest,
  syncGitHubInstallation,
  type GitHubInstallation,
  type GitHubRepository,
  type GitHubStatus,
} from '@/lib/api'
import { IntegrationCard } from './IntegrationCard'
import { relativeTime } from '@/lib/conversations'
import { submitManifest } from '@/lib/github-redirect'

const errorText = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback)

const defaultWebhookUrl = () => `${window.location.origin}/api/webhooks/github`

const EVENTS_SHOWN = 5

/** Consecutive identical events become one row with a count: editing a review sends many. */
function groupEvents(deliveries: GitHubStatus['deliveries']) {
  const groups: (GitHubStatus['deliveries'][number] & { count: number })[] = []
  for (const delivery of deliveries) {
    const last = groups[groups.length - 1]
    if (last && last.event === delivery.event && last.action === delivery.action && last.repository === delivery.repository) last.count += 1
    else groups.push({ ...delivery, count: 1 })
  }
  return groups
}

function RecentEvents({ deliveries }: { deliveries: GitHubStatus['deliveries'] }) {
  const [all, setAll] = useState(false)
  const groups = groupEvents(deliveries)
  return (
    <>
      <ul className="mt-2 grid grid-cols-1 gap-1.5" aria-label="Recent GitHub events">
        {(all ? groups : groups.slice(0, EVENTS_SHOWN)).map(delivery => (
          <li key={delivery.delivery_id} className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs sm:flex-nowrap">
            <span className="min-w-0 truncate font-mono">
              {delivery.event}
              {delivery.action ? `.${delivery.action}` : ''}
            </span>
            {delivery.count > 1 && <span className="shrink-0 rounded-full border border-[var(--phoson-hairline)] px-1.5 text-[0.65rem] text-muted-foreground">×{delivery.count}</span>}
            {delivery.repository && <span className="order-last w-full truncate text-muted-foreground sm:order-none sm:w-auto sm:min-w-0">{delivery.repository}</span>}
            <span className="ml-auto shrink-0 text-muted-foreground">{relativeTime(delivery.received_at)}</span>
          </li>
        ))}
      </ul>
      {groups.length > EVENTS_SHOWN && (
        <Button variant="ghost" size="sm" className="mt-1 h-7 px-2 text-xs text-muted-foreground" onClick={() => setAll(value => !value)} aria-expanded={all}>
          {all ? 'Show fewer' : `Show ${groups.length - EVENTS_SHOWN} more`}
        </Button>
      )}
    </>
  )
}

/** Creates the deployment's own GitHub App with everything filled in (GitHub's manifest flow). */
function CreateApp({ tunnelUrl }: { tunnelUrl?: string | null }) {
  const [organization, setOrganization] = useState('')
  const [webhookUrl, setWebhookUrl] = useState(() => tunnelUrl || defaultWebhookUrl())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(webhookUrl.trim())

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      const start = await startGitHubManifest({ origin: window.location.origin, webhook_url: webhookUrl.trim(), organization: organization.trim() || null })
      submitManifest(start.action, start.manifest)
    } catch (caught) {
      setError(errorText(caught, 'Could not start the GitHub setup.'))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="mt-4 grid gap-3 border-t border-[var(--phoson-hairline)] pt-4" aria-label="Create a GitHub App">
      <p className="text-xs text-muted-foreground">
        Phoson creates a private GitHub App for this installation. It can read code and pull requests and post reviews and comments. Approving or requesting changes still asks you first.
      </p>
      <label className="grid gap-1 text-xs">
        <span className="font-medium">Organization (optional)</span>
        <Input value={organization} onChange={event => setOrganization(event.target.value)} placeholder="Leave empty to create it under your account" className="h-8 text-xs md:text-xs" />
      </label>
      <label className="grid gap-1 text-xs">
        <span className="font-medium">Webhook URL</span>
        <Input value={webhookUrl} onChange={event => setWebhookUrl(event.target.value)} required className="h-8 font-mono text-xs md:text-xs" />
        <span className="text-muted-foreground">Where GitHub sends pull request events. It must be reachable from the internet.</span>
      </label>
      {local && (
        <p className="flex gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs" role="note">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
          <span>
            GitHub cannot reach this address. In development, create a channel at smee.io, paste its URL here, and forward it with{' '}
            <code className="font-mono">npx smee-client -u &lt;url&gt; -t {defaultWebhookUrl()}</code>.
          </span>
        </p>
      )}
      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" /> : <ExternalLink />}
          Create on GitHub
        </Button>
      </div>
    </form>
  )
}

function Repositories({ installation }: { installation: GitHubInstallation }) {
  const [repositories, setRepositories] = useState<GitHubRepository[] | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    listGitHubRepositories(installation.id, controller.signal)
      .then(setRepositories)
      .catch(caught => {
        if (!controller.signal.aborted) setError(errorText(caught, 'Could not load repositories.'))
      })
    return () => controller.abort()
  }, [installation.id])

  if (error) return <p className="mt-2 text-xs text-danger">{error}</p>
  if (!repositories) return <p className="mt-2 text-xs text-muted-foreground">Loading repositories…</p>
  if (repositories.length === 0) return <p className="mt-2 text-xs text-muted-foreground">No repositories are shared with the app yet.</p>
  return (
    <ul className="mt-2 grid gap-1" aria-label={`Repositories of ${installation.account_login}`}>
      {repositories.map(repository => (
        <li key={repository.full_name} className="flex items-center gap-2 text-xs">
          {repository.private ? <Lock className="size-3 text-muted-foreground" aria-label="Private" /> : <FolderGit2 className="size-3 text-muted-foreground" />}
          <a href={repository.html_url} target="_blank" rel="noreferrer" className="font-mono hover:underline">
            {repository.full_name}
          </a>
          {repository.default_branch && <span className="text-muted-foreground">{repository.default_branch}</span>}
        </li>
      ))}
    </ul>
  )
}

function Installation({ installation }: { installation: GitHubInstallation }) {
  const [open, setOpen] = useState(false)
  return (
    <li className="min-w-0 rounded-md border border-[var(--phoson-hairline)] px-3 py-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium">{installation.account_login}</span>
        <span className="text-muted-foreground">
          {installation.account_type === 'Organization' ? 'Organization' : 'Account'} · {installation.repository_selection === 'all' ? 'all repositories' : 'selected repositories'}
        </span>
        {installation.suspended && <StatusBadge tone="warning">Suspended</StatusBadge>}
        <span className="ml-auto flex gap-1">
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setOpen(value => !value)} aria-expanded={open}>
            {open ? 'Hide repositories' : 'Repositories'}
          </Button>
          <Button variant="ghost" size="sm" className="h-7 text-xs" asChild>
            <a href={installation.settings_url} target="_blank" rel="noreferrer">
              Change access
            </a>
          </Button>
        </span>
      </div>
      {open && <Repositories installation={installation} />}
    </li>
  )
}

function ConnectedApp({ status, onChange, onNotice }: { status: GitHubStatus; onChange: (status: GitHubStatus) => void; onNotice: (message: string) => void }) {
  const app = status.app!
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)

  async function disconnect() {
    setBusy(true)
    try {
      await disconnectGitHub()
      onChange({ app: null, installations: [], deliveries: [] })
      onNotice(`Disconnected. ${app.name} still exists on GitHub; delete it there if you no longer need it.`)
    } catch (caught) {
      onNotice(errorText(caught, 'Could not disconnect GitHub.'))
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }

  async function refresh() {
    try {
      onChange(await getGitHub())
    } catch (caught) {
      onNotice(errorText(caught, 'Could not refresh GitHub.'))
    }
  }

  return (
    <>
      <div className="mt-4 border-t border-[var(--phoson-hairline)] pt-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-medium">Installed on</h4>
          <Button variant="outline" size="sm" className="h-7 text-xs" asChild>
            <a href={app.install_url}>
              <Plus />
              {status.installations.length ? 'Install on another account' : 'Install on GitHub'}
            </a>
          </Button>
        </div>
        {status.installations.length ? (
          <ul className="mt-2 grid grid-cols-1 gap-2">
            {status.installations.map(installation => (
              <Installation key={installation.id} installation={installation} />
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">Not installed yet. Install the app and choose the repositories its agents may review.</p>
        )}
      </div>

      <div className="mt-4 border-t border-[var(--phoson-hairline)] pt-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-medium">Recent events</h4>
          <Button variant="ghost" size="icon" className="size-7" onClick={() => void refresh()} aria-label="Refresh GitHub">
            <RefreshCw className="size-3.5" />
          </Button>
        </div>
        {status.deliveries.length ? (
          <RecentEvents deliveries={status.deliveries} />
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">
            No events yet. GitHub sends them to <span className="font-mono">{app.webhook_url}</span>.
          </p>
        )}
      </div>

      <div className="mt-4 flex justify-end gap-2 border-t border-[var(--phoson-hairline)] pt-3">
        {confirming ? (
          <>
            <span className="mr-auto self-center text-xs text-muted-foreground">Agents lose GitHub access. The app stays on GitHub.</span>
            <Button variant="ghost" size="sm" onClick={() => setConfirming(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="outline" size="sm" className="text-danger" onClick={() => void disconnect()} disabled={busy}>
              Disconnect
            </Button>
          </>
        ) : (
          <Button variant="ghost" size="sm" className="h-7 text-xs text-muted-foreground" onClick={() => setConfirming(true)}>
            Disconnect
          </Button>
        )}
      </div>
    </>
  )
}

/**
 * GitHub sends the browser back to /integrations/github/created (app created, with a one-time
 * code) or /integrations/github/installed (app installed). Finish the step, then show the page.
 */
function useGitHubReturn(onStatus: (status: GitHubStatus) => void, onNotice: (message: string) => void) {
  const step = /^\/integrations\/github\/(created|installed)\/?$/.exec(useLocation().pathname)?.[1]
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const handled = useRef(false)

  useEffect(() => {
    if (!step || handled.current) return
    handled.current = true
    const code = params.get('code')
    const state = params.get('state')
    const installation = Number(params.get('installation_id'))
    let work: Promise<GitHubStatus> | null = null
    let done = ''
    if (step === 'created' && code && state) {
      work = completeGitHubManifest(code, state)
      done = 'GitHub App created. Install it on the repositories your agents should review.'
    } else if (step === 'installed' && installation > 0) {
      work = syncGitHubInstallation(installation)
      done = 'GitHub App installed.'
    }
    if (!work) {
      navigate('/integrations', { replace: true })
      return
    }
    work
      .then(status => {
        onStatus(status)
        onNotice(done)
      })
      .catch(caught => onNotice(errorText(caught, 'GitHub setup did not finish.')))
      .finally(() => navigate('/integrations', { replace: true }))
  }, [step, params, navigate, onStatus, onNotice])

  return Boolean(step)
}

export function GitHubPanel({ onNotice }: { onNotice: (message: string) => void }) {
  const [status, setStatus] = useState<GitHubStatus | null>(null)
  const [error, setError] = useState('')
  const returning = useGitHubReturn(setStatus, onNotice)
  const onStatus = useCallback((next: GitHubStatus) => setStatus(next), [])

  useEffect(() => {
    if (returning) return
    const controller = new AbortController()
    getGitHub(controller.signal)
      .then(setStatus)
      .catch(caught => {
        if (!controller.signal.aborted) setError(errorText(caught, 'Could not load GitHub.'))
      })
    return () => controller.abort()
  }, [returning])

  const app = status?.app
  return (
    <IntegrationCard
      icon={<BrandLogo id="github" size={18} fallback={FolderGit2} />}
      title="GitHub"
      status={app && <StatusBadge tone={status.installations.length ? 'success' : 'warning'}>{status.installations.length ? 'Connected' : 'Not installed'}</StatusBadge>}
      description={
        app ? (
          <>
            <a href={app.html_url} target="_blank" rel="noreferrer" className="hover:underline">
              {app.name}
            </a>{' '}
            · owned by {app.owner_login}
          </>
        ) : (
          'Pull requests, reviews and repository events, through your own GitHub App.'
        )
      }
    >
      {app && <ConnectedApp status={status} onChange={onStatus} onNotice={onNotice} />}
      {error && <p className="mt-3 text-xs text-danger">{error}</p>}
      {(returning || (!status && !error)) && (
        <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" />
          {returning ? 'Finishing the GitHub setup…' : 'Loading…'}
        </p>
      )}
      {status && !app && !returning && <CreateApp tunnelUrl={status.tunnel_webhook_url} />}
    </IntegrationCard>
  )
}
