import { useEffect, useState } from 'react'
import { Link } from 'react-router'

import { Switch } from '@/components/ui/switch'
import { ApiError, getVoiceSettings, saveVoiceSettings, speechModels, transcriptionModels, type SpeechModel, type VoiceChange, type VoiceSettings } from '@/lib/api'
import { SettingsCard } from './controls'

const SPANISH = ['F1', 'F2', 'F3', 'F4', 'F5', 'M1', 'M2', 'M3', 'M4', 'M5']
const ENGLISH: [string, string][] = [
  ['af_heart', 'Heart (US, female)'],
  ['af_bella', 'Bella (US, female)'],
  ['am_michael', 'Michael (US, male)'],
  ['am_puck', 'Puck (US, male)'],
  ['bf_emma', 'Emma (British, female)'],
  ['bm_george', 'George (British, male)'],
]
const SPEEDS = [0.9, 1, 1.15, 1.3, 1.45, 1.6]
const REPLIES: [VoiceSettings['replies'], string][] = [
  ['when_spoken', 'When I send a voice note'],
  ['always', 'Always'],
  ['never', 'Never'],
]

const select = 'h-8 rounded-md border border-[var(--dashboard-border)] bg-[var(--phoson-surface)] px-2 text-xs disabled:opacity-50'

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-wrap items-center justify-between gap-2 py-2 text-[0.8125rem]">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

/** Voice in the web chat and on Telegram; each change is saved at once. */
export function VoiceSection() {
  const [voice, setVoice] = useState<VoiceSettings | null>(null)
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    getVoiceSettings().then(setVoice, (cause: unknown) => setLoadError(cause instanceof ApiError ? cause.message : 'Could not load the voice settings.'))
  }, [])

  if (!voice) {
    return (
      <SettingsCard title="Voice">
        <p role={loadError ? 'alert' : 'status'} className={loadError ? 'text-xs text-danger' : 'text-xs text-muted-foreground'}>{loadError || 'Loading…'}</p>
      </SettingsCard>
    )
  }
  return <VoiceForm voice={voice} onSaved={setVoice} />
}

function VoiceForm({ voice, onSaved }: { voice: VoiceSettings; onSaved: (voice: VoiceSettings) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Groq was picked but has no key yet: ask for it before switching.
  const [askingKey, setAskingKey] = useState(false)
  const [key, setKey] = useState('')
  const [models, setModels] = useState<string[]>([])

  useEffect(() => {
    let current = true
    setModels([])
    if (voice.transcriber !== 'local') {
      transcriptionModels(voice.transcriber).then(
        names => current && setModels(names),
        (cause: unknown) => current && setError(cause instanceof ApiError ? cause.message : 'Could not list the models.'),
      )
    }
    return () => {
      current = false
    }
  }, [voice.transcriber, voice.groq_key])

  const [speakers, setSpeakers] = useState<SpeechModel[]>([])

  useEffect(() => {
    let current = true
    if (voice.speaker === 'openrouter') {
      speechModels().then(
        list => current && setSpeakers(list),
        (cause: unknown) => current && setError(cause instanceof ApiError ? cause.message : 'Could not list the models.'),
      )
    }
    return () => {
      current = false
    }
  }, [voice.speaker])

  async function save(change: VoiceChange) {
    setBusy(true)
    setError('')
    try {
      onSaved(await saveVoiceSettings(change))
      // Other settings must not throw away a key still being typed.
      if (change.groq_key !== undefined || change.transcriber !== undefined) {
        setAskingKey(false)
        setKey('')
      }
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not save the voice settings.')
    } finally {
      setBusy(false)
    }
  }

  // A speed set by asking the agent may not be one of the listed ones.
  const speeds = SPEEDS.includes(voice.speed) ? SPEEDS : [...SPEEDS, voice.speed].sort((a, b) => a - b)

  // A chosen speech model has its own voices; otherwise the ones of this server are used.
  const own = voice.speaker === 'openrouter' && voice.speech_model !== ''
  const ownVoices = speakers.find(model => model.id === voice.speech_model)?.voices ?? []
  const ownVoice = (name: 'speech_voice_es' | 'speech_voice_en') => (
    <select className={`${select} max-w-[16rem]`} value={voice[name]} onChange={event => void save({ [name]: event.target.value })}>
      {[...new Set([...ownVoices, voice[name]].filter(Boolean))].map(id => <option key={id} value={id}>{id}</option>)}
    </select>
  )

  return (
    <fieldset disabled={busy} className="grid gap-4">
      <legend className="sr-only">Voice</legend>
      <SettingsCard title="Transcription">
        <Row label="Transcribe with">
          <select className={select} value={askingKey ? 'groq' : voice.transcriber} onChange={event => {
            const transcriber = event.target.value as VoiceSettings['transcriber']
            if (transcriber === 'groq' && !voice.groq_key) setAskingKey(true)
            else { setAskingKey(false); void save({ transcriber }) }
          }}>
            <option value="local">This server</option>
            <option value="openrouter" disabled={!voice.openrouter}>OpenRouter</option>
            <option value="groq">Groq</option>
          </select>
        </Row>
        {voice.transcriber !== 'local' && (
          <Row label="Transcription model">
            <select className={`${select} max-w-[16rem]`} value={voice.transcription_model} onChange={event => void save({ transcription_model: event.target.value })}>
              <option value="">Default (Whisper large v3 turbo)</option>
              {[...new Set([...models, voice.transcription_model].filter(Boolean))].map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </Row>
        )}
        {askingKey && (
          <div className="flex flex-wrap items-center justify-end gap-2 py-1">
            <input type="password" aria-label="Groq API key" autoComplete="off" placeholder="gsk_…" value={key}
              onChange={event => setKey(event.target.value)} className={`${select} min-w-0 flex-1`} />
            <button type="button" className={select} disabled={!key.trim()} onClick={() => void save({ groq_key: key.trim(), transcriber: 'groq' })}>Save key</button>
          </div>
        )}
        {voice.groq_key && (
          <div className="flex justify-end">
            <button type="button" className="text-[0.7rem] text-muted-foreground underline" onClick={() => void save({ groq_key: '' })}>Remove Groq key</button>
          </div>
        )}
      </SettingsCard>
      <SettingsCard title="Speech">
        <Row label="Speak with">
          <select className={select} value={voice.speaker} onChange={event => void save({ speaker: event.target.value as VoiceSettings['speaker'] })}>
            <option value="local">This server</option>
            <option value="openrouter" disabled={!voice.openrouter}>OpenRouter</option>
          </select>
        </Row>
        {voice.speaker === 'openrouter' && (
          <Row label="Speech model">
            <select className={`${select} max-w-[16rem]`} value={voice.speech_model} onChange={event => void save({ speech_model: event.target.value })}>
              <option value="">Default (Kokoro 82M)</option>
              {[...new Set([...speakers.map(model => model.id), voice.speech_model].filter(Boolean))].map(id => <option key={id} value={id}>{id}</option>)}
            </select>
          </Row>
        )}
        <Row label="Spanish voice">
          {own ? ownVoice('speech_voice_es') : <select className={select} value={voice.voice_es} onChange={event => void save({ voice_es: event.target.value })}>
            {SPANISH.map(id => <option key={id} value={id}>{`${id} (${id.startsWith('F') ? 'female' : 'male'})`}</option>)}
          </select>}
        </Row>
        <Row label="English voice">
          {own ? ownVoice('speech_voice_en') : <select className={select} value={voice.voice_en} onChange={event => void save({ voice_en: event.target.value })}>
            {ENGLISH.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>}
        </Row>
        <Row label="Speaking speed">
          <select className={select} value={voice.speed} onChange={event => void save({ speed: Number(event.target.value) })}>
            {speeds.map(speed => <option key={speed} value={speed}>{speed === 1 ? '1× (natural)' : `${speed}×`}</option>)}
          </select>
        </Row>
      </SettingsCard>
      <SettingsCard title="Telegram">
        <Row label="Understand voice notes">
          <Switch checked={voice.input} onCheckedChange={input => void save({ input })} aria-label="Understand voice notes" />
        </Row>
        <Row label="Reply with audio">
          <select className={select} value={voice.replies} onChange={event => void save({ replies: event.target.value as VoiceSettings['replies'] })}>
            {REPLIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Row>
        <p className="text-[0.7rem] text-muted-foreground">
          Long replies, and ones that are mostly code or tables, are only written. <Link to="/channels" className="underline underline-offset-2">Connect your bot in Channels.</Link>
        </p>
      </SettingsCard>
      <p className="text-[0.7rem] text-muted-foreground">
        The web chat and Telegram use the same transcription and voices. OpenRouter and Groq are faster on small servers, but your audio
        or the reply text is sent to them, and they may charge you. If they fail, this server does the work.
        {!voice.openrouter && <> To use OpenRouter, <Link to="?settings=models" className="underline underline-offset-2">add its connection in Models</Link>.</>}
        {voice.speaker === 'openrouter' && !own && ' OpenRouter speaks Spanish with its own voices, male or female as chosen above.'}
        {own && ' Some voices are made for one language. Prices differ a lot between models, and these charges are not counted in your monthly limit.'}
        {' '}You can also ask your agent to change how Telegram replies.
      </p>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </fieldset>
  )
}
