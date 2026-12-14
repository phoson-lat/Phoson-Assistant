import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, getAppSettings, getSandboxStatus, patchAppSettings, type AppSettings, type SandboxStatus } from '@/lib/api'
import { Field, SectionTitle, ToggleRow } from './controls'

const parseEntries = (text: string) => text.split(/[\n,]+/).map(entry => entry.trim()).filter(Boolean)

const errorText = (error: unknown) => (error instanceof ApiError ? error.message : 'Could not reach the server. Try again.')

export function ServerSection() {
  const [loaded, setLoaded] = useState<AppSettings | null>(null)
  const [ollamaText, setOllamaText] = useState('')
  const [vllmText, setVllmText] = useState('')
  const [versionRepo, setVersionRepo] = useState('')
  const [sandboxEnabled, setSandboxEnabled] = useState(false)
  const [allowRoot, setAllowRoot] = useState(false)
  const [password, setPassword] = useState('')
  const [confirmRoot, setConfirmRoot] = useState(false)
  const [status, setStatus] = useState<SandboxStatus | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [saving, setSaving] = useState(false)

  const apply = (settings: AppSettings) => {
    setLoaded(settings)
    setOllamaText(settings.ollama_allowlist.join('\n'))
    setVllmText(settings.vllm_allowlist.join('\n'))
    setVersionRepo(settings.version_repo)
    setSandboxEnabled(settings.sandbox_enabled)
    setAllowRoot(settings.sandbox_allow_root)
    setPassword('')
    setConfirmRoot(false)
  }

  const refreshStatus = () => getSandboxStatus().then(setStatus).catch(() => setStatus(null))

  useEffect(() => {
    let alive = true
    getAppSettings()
      .then(settings => {
        if (alive) apply(settings)
      })
      .catch((caught: unknown) => {
        if (alive) setError(errorText(caught))
      })
    void refreshStatus()
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  if (error) {
    return (
      <div className="space-y-5">
        <SectionTitle title="Server" hint="Instance-wide settings for this Phoson server." />
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      </div>
    )
  }

  if (!loaded) {
    return (
      <div className="space-y-5">
        <SectionTitle title="Server" hint="Instance-wide settings for this Phoson server." />
        <p className="text-sm text-muted-foreground">Loading server settings…</p>
      </div>
    )
  }

  const rootChanged = allowRoot !== loaded.sandbox_allow_root
  const rootUnlocked = !rootChanged || (password.length > 0 && (!allowRoot || confirmRoot))

  const save = async () => {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const patch: Parameters<typeof patchAppSettings>[0] = {}
      const ollama = parseEntries(ollamaText)
      const vllm = parseEntries(vllmText)
      if (ollama.join('\n') !== loaded.ollama_allowlist.join('\n')) patch.ollama_allowlist = ollama
      if (vllm.join('\n') !== loaded.vllm_allowlist.join('\n')) patch.vllm_allowlist = vllm
      if (versionRepo.trim() !== loaded.version_repo) patch.version_repo = versionRepo.trim()
      if (sandboxEnabled !== loaded.sandbox_enabled) patch.sandbox_enabled = sandboxEnabled
      if (rootChanged) {
        patch.sandbox_allow_root = allowRoot
        patch.current_password = password
        patch.confirm_allow_root = confirmRoot
      }
      if (Object.keys(patch).length === 0) {
        setNotice('No changes to save.')
        return
      }
      apply(await patchAppSettings(patch))
      setNotice('Server settings saved.')
      void refreshStatus()
    } catch (caught) {
      setError(errorText(caught))
    } finally {
      setSaving(false)
    }
  }

  const reachableText = status === null ? 'Unknown' : status.reachable === null ? 'Not configured (no SANDBOX_URL)' : status.reachable ? 'Reachable' : 'Unreachable'

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Server"
        hint="Instance-wide settings. Database credentials, the credential-encryption key and sandbox secrets stay in deployment environment variables and are never stored here."
      />
      <div className="space-y-4">
        <Field label="Ollama allowlist" htmlFor="server-ollama-allowlist" hint="One exact base URL per line. Only these Ollama endpoints can be used.">
          <Textarea
            id="server-ollama-allowlist"
            value={ollamaText}
            onChange={event => setOllamaText(event.target.value)}
            placeholder="http://127.0.0.1:11434"
            rows={3}
            className="text-xs"
          />
        </Field>
        <Field label="vLLM allowlist" htmlFor="server-vllm-allowlist" hint="One exact base URL per line. Only these vLLM endpoints can be used.">
          <Textarea
            id="server-vllm-allowlist"
            value={vllmText}
            onChange={event => setVllmText(event.target.value)}
            placeholder="http://vllm:8000/v1"
            rows={3}
            className="text-xs"
          />
        </Field>
        <Field label="Update repository" htmlFor="server-version-repo" hint="owner/repo checked for new Phoson releases. Leave empty for the default.">
          <Input id="server-version-repo" value={versionRepo} onChange={event => setVersionRepo(event.target.value)} placeholder="phoson-lat/Phoson-Assistant" className="h-9 text-xs md:text-xs" />
        </Field>
      </div>

      <div className="space-y-4 border-t border-[var(--phoson-hairline)] pt-5">
        <SectionTitle title="Sandbox" hint="The isolated worker agents run commands in. Enabling it here only works when the sandbox service is provisioned by the deployment." />
        <ToggleRow
          id="server-sandbox-enabled"
          label="Enable sandbox tool"
          hint="Agents get the sandbox_exec tool; commands run as the unprivileged phos user by default."
          checked={sandboxEnabled}
          onChange={setSandboxEnabled}
        />
        <ToggleRow
          id="server-sandbox-root"
          label="Allow root execution in sandbox"
          hint="Opt-in per command. Changing this requires your password and takes effect for new tasks."
          checked={allowRoot}
          onChange={setAllowRoot}
        />
        {allowRoot && (
          <p className="flex items-center gap-1.5 text-[0.68rem] text-warning" role="status">
            <AlertTriangle className="size-3.5" />
            Root execution lets sandbox commands modify the sandbox system itself. The deployment kill-switch (SANDBOX_ALLOW_ROOT on the sandbox service) must also allow it.
          </p>
        )}
        {rootChanged && (
          <div className="space-y-3 rounded-lg border border-[var(--phoson-hairline)] p-3">
            <Field label="Current password" htmlFor="server-root-password" hint="Required to change the root execution setting.">
              <Input id="server-root-password" type="password" value={password} onChange={event => setPassword(event.target.value)} className="h-9 text-xs md:text-xs" autoComplete="current-password" />
            </Field>
            {allowRoot && (
              <label className="flex items-start gap-2 text-xs text-muted-foreground">
                <input type="checkbox" checked={confirmRoot} onChange={event => setConfirmRoot(event.target.checked)} className="mt-0.5" />
                <span>I understand this lets agent commands run as root inside the sandbox.</span>
              </label>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>
            Service: <span className="text-foreground">{reachableText}</span>
          </span>
          <span>
            URL configured: <span className="text-foreground">{status?.url_configured ? 'yes' : 'no'}</span>
          </span>
          <span>
            Secret configured: <span className="text-foreground">{status?.secret_configured ? 'yes' : 'no'}</span>
          </span>
          <span>
            Sandbox root kill-switch: <span className="text-foreground">{status?.sandbox_allow_root == null ? 'Unknown' : status.sandbox_allow_root ? 'On' : 'Off'}</span>
          </span>
          <Button variant="ghost" size="sm" onClick={() => void refreshStatus()}>
            Refresh status
          </Button>
        </div>
        {status && typeof status.sandbox_allow_root === 'boolean' && status.sandbox_allow_root !== loaded.sandbox_allow_root && (
          <p className="flex items-center gap-1.5 text-[0.68rem] text-warning" role="status">
            <AlertTriangle className="size-3.5" />
            This setting and the sandbox service kill-switch disagree — root commands will be rejected by the sandbox until SANDBOX_ALLOW_ROOT on the sandbox service matches this toggle.
          </p>
        )}
      </div>

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-success">
          {notice}
        </p>
      )}
      <div className="flex justify-end border-t border-[var(--phoson-hairline)] pt-4">
        <Button size="sm" onClick={() => void save()} disabled={saving || !rootUnlocked}>
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
      </div>
      <Label className="sr-only">Server settings</Label>
    </div>
  )
}
