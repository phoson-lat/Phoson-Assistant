import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { BookMarked, Check, Loader2, Trash2 } from 'lucide-react'
import { useSearchParams } from 'react-router'

import { IconTile, Notice, Page, PageHeader, Panel, StatusBadge, useNotice } from '@/components/page'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { ApiError, approveSkill, deleteSkill, getSkill, importSkill, listSkills, rejectSkill, setSkillEnabled, type Skill, type SkillDetail } from '@/lib/api'

const errorText = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback)

/** Shown as written, never rendered: what is approved is the text the agent reads. */
function Text({ label, children }: { label: string; children: string }) {
  return (
    <pre aria-label={label} tabIndex={0} className="max-h-[28rem] overflow-auto rounded-md border border-[var(--dashboard-border)] bg-[var(--phoson-surface-2)] px-3 py-2 font-mono text-[0.72rem] break-words whitespace-pre-wrap">
      {children}
    </pre>
  )
}

const Source = ({ url }: { url: string | null }) =>
  url ? (
    <p className="text-xs text-muted-foreground">
      From <span className="font-mono break-all">{url}</span>. Only this file was downloaded, not others it may mention.
    </p>
  ) : null

function Detail({ id, onChanged, onRemoved, onNotice }: {
  id: number
  onChanged: () => void
  onRemoved: () => void
  onNotice: (message: string) => void
}) {
  const [skill, setSkill] = useState<SkillDetail | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [current, setCurrent] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const load = useCallback(
    () => getSkill(id).then(setSkill, caught => setError(errorText(caught, 'Could not load the skill.'))),
    [id],
  )
  useEffect(() => {
    void load()
  }, [load])

  async function run(action: () => Promise<void>, fallback: string) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (caught) {
      setError(errorText(caught, fallback))
      // A newer proposal arrived: show what there is now.
      if (caught instanceof ApiError && caught.status === 409) await load()
    } finally {
      setBusy(false)
    }
  }

  if (!skill) return <p className="mt-3 text-xs text-muted-foreground">{error || 'Loading…'}</p>

  return (
    <div className="mt-3 space-y-3 border-t border-[var(--phoson-hairline)] pt-3">
      {skill.pending ? (
        <>
          <p className="text-xs font-medium">{skill.approved ? 'A new version waits for you. The one in use does not change until you approve.' : 'Read it all before approving: agents will follow it.'}</p>
          <p className="text-xs">
            <span className="text-muted-foreground">When agents use it: </span>
            {skill.proposed_description}
          </p>
          <Source url={skill.proposed_source} />
          <Text label="Proposed instructions">{skill.proposed_instructions ?? ''}</Text>
          {skill.approved && (
            <>
              <Button variant="ghost" size="sm" className="h-7 text-xs" aria-expanded={current} onClick={() => setCurrent(value => !value)}>
                {current ? 'Hide the version in use' : 'Show the version in use'}
              </Button>
              {current && (
                <>
                  <p className="text-xs">
                    <span className="text-muted-foreground">When agents use it: </span>
                    {skill.description}
                  </p>
                  <Text label="Instructions in use">{skill.instructions}</Text>
                </>
              )}
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(async () => {
              await rejectSkill(skill.id, skill.revision)
              onNotice(`Rejected ${skill.name}.`)
              if (skill.approved) {
                await load()
                onChanged()
              } else onRemoved()
            }, 'Could not reject it.')}>
              Reject
            </Button>
            <Button size="sm" disabled={busy} onClick={() => run(async () => {
              setSkill(await approveSkill(skill.id, skill.revision))
              onNotice(`Approved ${skill.name}.`)
              onChanged()
            }, 'Could not approve it.')}>
              {busy ? <Loader2 className="animate-spin" /> : <Check />}
              Approve
            </Button>
          </div>
        </>
      ) : (
        <>
          <Source url={skill.source} />
          <Text label="Instructions">{skill.instructions}</Text>
        </>
      )}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      {skill.approved && (
        <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
          {deleting ? (
            <>
              <span className="mr-auto">Delete this skill and any pending version?</span>
              <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setDeleting(false)}>
                Keep
              </Button>
              <Button variant="destructive" size="sm" className="h-7" disabled={busy} onClick={() => run(async () => {
                await deleteSkill(skill.id)
                onNotice(`Deleted ${skill.name}.`)
                onRemoved()
              }, 'Could not delete it.')}>
                Confirm delete
              </Button>
            </>
          ) : (
            <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setDeleting(true)}>
              <Trash2 />
              Delete
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

function ImportForm({ onImported }: { onImported: (skill: SkillDetail) => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      onImported(await importSkill(url.trim()))
      setUrl('')
    } catch (caught) {
      setError(errorText(caught, 'Could not import the skill.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} aria-label="Import a skill" className="mt-6 space-y-1.5">
      <div className="flex gap-2">
        <Input value={url} onChange={event => setUrl(event.target.value)} required type="url" aria-label="GitHub address" disabled={busy} placeholder="https://github.com/owner/repo/tree/main/skills/name" className="h-8 font-mono text-xs md:text-xs" />
        <Button type="submit" size="sm" disabled={busy}>
          {busy && <Loader2 className="animate-spin" />}
          Import
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">A SKILL.md from a public GitHub repository. You review it before any agent uses it.</p>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </form>
  )
}

export default function SkillsPage() {
  const { notice, setNotice, clear } = useNotice()
  const [params, setParams] = useSearchParams()
  const [skills, setSkills] = useState<Skill[] | null>(null)
  const [error, setError] = useState('')
  const open = Number(params.get('review')) || null
  // Remounts the open skill when an import brings a new version of it.
  const [imports, setImports] = useState(0)

  const request = useRef(0)
  const load = useCallback(() => {
    const mine = ++request.current
    // An older answer arriving late must not undo a newer one.
    return listSkills().then(
      found => {
        if (mine !== request.current) return
        setSkills(found)
        setError('')
      },
      caught => {
        if (mine === request.current) setError(errorText(caught, 'Could not load skills.'))
      },
    )
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  // Read when used: an import can finish after the address changed, with settings open for one.
  const address = useRef(params)
  address.current = params
  const show = (id: number | null) => {
    const next = new URLSearchParams(address.current)
    if (id === null) next.delete('review')
    else next.set('review', String(id))
    setParams(next, { replace: true })
  }

  return (
    <Page labelledBy="page-title">
      <PageHeader title="Skills" subtitle="Ways of doing things your agents follow. Ask an agent in the chat to write one, or import it." />
      <Notice message={notice} onDismiss={clear} className="mt-6" />
      <ImportForm onImported={skill => {
        setImports(value => value + 1)
        void load()
        show(skill.id)
      }} />
      {error && <p role="alert" className="mt-4 text-xs text-danger">{error}</p>}
      {skills?.length === 0 && <p className="mt-8 text-sm text-muted-foreground">No skills yet.</p>}
      <ul className="mt-6 space-y-3">
        {skills?.map(skill => (
          <li key={skill.id}>
            <Panel className="p-4">
              <div className="flex items-start gap-3">
                <IconTile icon={BookMarked} />
                <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={open === skill.id} onClick={() => show(open === skill.id ? null : skill.id)}>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-medium">{skill.name}</span>
                    {skill.pending && <StatusBadge tone="warning">Needs review</StatusBadge>}
                    {skill.approved && <StatusBadge tone={skill.enabled ? 'success' : 'muted'}>{skill.enabled ? 'Active' : 'Off'}</StatusBadge>}
                  </span>
                  {/* A new skill's review shows the description itself. */}
                  {!(open === skill.id && !skill.approved) && <span className="mt-0.5 block text-xs text-muted-foreground">{skill.description}</span>}
                </button>
                {skill.approved && (
                  <Switch checked={skill.enabled} aria-label={`Use ${skill.name}`} onCheckedChange={async enabled => {
                    try {
                      await setSkillEnabled(skill.id, enabled)
                    } catch (caught) {
                      setNotice(errorText(caught, 'Could not update the skill.'))
                    }
                    await load()
                  }} />
                )}
              </div>
              {open === skill.id && (
                <Detail key={`${skill.id}-${imports}`} id={skill.id} onChanged={() => void load()} onNotice={setNotice} onRemoved={() => {
                  show(null)
                  void load()
                }} />
              )}
            </Panel>
          </li>
        ))}
      </ul>
    </Page>
  )
}
