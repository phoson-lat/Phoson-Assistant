import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { forceVersionCheck, getUpdateStatus, getVersion, startUpdate, type UpdateStatus, type VersionInfo } from '@/lib/api'
import { ErrorText } from '@/components/ui/error-text'
import { Spinner } from '@/components/ui/spinner'
import { SectionTitle } from './controls'

const POLL_MS = 3000

const message = (cause: unknown, fallback: string) => (cause instanceof Error ? cause.message : fallback)

/** The installed version, checking for a newer release and, for administrators, installing it. */
export function AboutSection({ canUpdate }: { canUpdate: boolean }) {
  const [info, setInfo] = useState<VersionInfo | null>(null)
  const [update, setUpdate] = useState<UpdateStatus | null>(null)
  const [checking, setChecking] = useState(true)
  const [confirming, setConfirming] = useState(false)
  const [starting, setStarting] = useState(false)
  // An update followed from this window: its outcome is worth showing, unlike an old one.
  const [watching, setWatching] = useState(false)
  const [error, setError] = useState('')

  const inProgress = update?.state === 'requested' || update?.state === 'running'

  useEffect(() => {
    let current = true
    getVersion()
      .then(value => current && setInfo(value))
      .catch(cause => current && setError(message(cause, 'Could not load the version.')))
      .finally(() => current && setChecking(false))
    if (canUpdate) {
      getUpdateStatus()
        .then(value => current && setUpdate(value))
        .catch(() => {})
    }
    return () => {
      current = false
    }
  }, [canUpdate])

  useEffect(() => {
    if (!inProgress) return
    setWatching(true)
    const timer = window.setInterval(() => {
      getUpdateStatus()
        .then(value => {
          setUpdate(value)
          if (value.state === 'succeeded') getVersion().then(setInfo).catch(() => {})
        })
        // The server is unreachable while it restarts; keep asking.
        .catch(() => {})
    }, POLL_MS)
    return () => window.clearInterval(timer)
  }, [inProgress])

  async function check() {
    setChecking(true)
    setError('')
    try {
      setInfo(await forceVersionCheck())
    } catch (cause) {
      setError(message(cause, 'Could not check for updates.'))
    } finally {
      setChecking(false)
    }
  }

  async function install() {
    setStarting(true)
    setError('')
    try {
      setUpdate(await startUpdate())
      setConfirming(false)
    } catch (cause) {
      setError(message(cause, 'Could not start the update.'))
    } finally {
      setStarting(false)
    }
  }

  const available = Boolean(info?.update_available)

  return (
    <div className="space-y-5">
      <SectionTitle title="About" hint="Version information and updates." />

      <div className="space-y-3 rounded-xl border border-hairline p-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-medium">{info ? `Version ${info.current}` : 'Version'}</p>
            <p className="mt-0.5 text-muted-foreground" aria-live="polite">
              {checking ? 'Checking…' : available ? `Version ${info?.latest} is available.` : info?.latest ? 'You are up to date.' : 'The latest release could not be checked.'}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void check()} disabled={checking || inProgress}>
            <RefreshCw className={checking ? 'animate-spin' : undefined} />
            Check for updates
          </Button>
        </div>

        {available && info?.release_url && (
          <a href={info.release_url} target="_blank" rel="noopener noreferrer" className="inline-block text-violet-soft underline">
            Release notes
          </a>
        )}

        {available && !inProgress && canUpdate && update?.supported && (
          <div className="border-t border-hairline pt-3">
            {confirming ? (
              <div className="space-y-2">
                <p className="text-warning">
                  The app will restart and be unavailable for a few minutes. Running agent tasks are interrupted. The database is backed up first.
                </p>
                <div className="flex gap-2">
                  <Button size="sm" onClick={() => void install()} disabled={starting}>
                    {starting && <Spinner />}
                    Update now
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setConfirming(false)} disabled={starting}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <Button size="sm" onClick={() => setConfirming(true)}>
                Update to {info?.latest}
              </Button>
            )}
          </div>
        )}

        {available && canUpdate && update && !update.supported && (
          <p className="text-muted-foreground">
            To update from here, run <code className="font-mono">./install.sh</code> once on the server.
          </p>
        )}

        {inProgress && (
          <p role="status" className="flex items-center gap-2 border-t border-hairline pt-3">
            <Spinner />
            {update?.message}
          </p>
        )}
        {update?.state === 'failed' && (
          <ErrorText className="text-[length:inherit]">
            The update to {update.version} failed: {update.message}
          </ErrorText>
        )}
        {watching && update?.state === 'succeeded' && (
          <div role="status" className="flex flex-wrap items-center gap-3 text-success">
            {update.message}
            <Button size="sm" onClick={() => window.location.reload()}>
              Reload
            </Button>
          </div>
        )}
        {error && (
          <ErrorText className="text-[length:inherit]">
            {error}
          </ErrorText>
        )}
      </div>
    </div>
  )
}
