import { useState } from 'react'

import { Switch } from '@/components/ui/switch'
import { ApiError, setTelegramVoice, type TelegramStatus, type TelegramVoice, type TelegramVoiceChange } from '@/lib/api'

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
const REPLIES: [TelegramVoice['replies'], string][] = [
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

/** How the bot handles voice; each change is saved at once. */
export function VoiceSettings({ voice, onSaved }: { voice: TelegramVoice; onSaved: (status: TelegramStatus) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Groq was picked but has no key yet: ask for it before switching.
  const [askingKey, setAskingKey] = useState(false)
  const [key, setKey] = useState('')

  async function save(change: TelegramVoiceChange) {
    setBusy(true)
    setError('')
    try {
      onSaved(await setTelegramVoice(change))
      setAskingKey(false)
      setKey('')
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'Could not save the voice settings.')
    } finally {
      setBusy(false)
    }
  }

  // A speed set by asking the agent may not be one of the listed ones.
  const speeds = SPEEDS.includes(voice.speed) ? SPEEDS : [...SPEEDS, voice.speed].sort((a, b) => a - b)
  const silent = voice.replies === 'never'

  return (
    <fieldset disabled={busy} className="mt-3 border-t border-[var(--phoson-hairline)] pt-3">
      <legend className="sr-only">Voice</legend>
      <h3 className="text-xs font-medium">Voice</h3>
      <Row label="Understand voice notes">
        <Switch checked={voice.input} onCheckedChange={input => void save({ input })} aria-label="Understand voice notes" />
      </Row>
      <Row label="Transcribe with">
        <select className={select} value={askingKey ? 'groq' : voice.transcriber} onChange={event => {
          const transcriber = event.target.value as TelegramVoice['transcriber']
          if (transcriber === 'groq' && !voice.groq_key) setAskingKey(true)
          else { setAskingKey(false); void save({ transcriber }) }
        }}>
          <option value="local">This server</option>
          <option value="openrouter" disabled={!voice.openrouter}>OpenRouter</option>
          <option value="groq">Groq</option>
        </select>
      </Row>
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
      <Row label="Reply with audio">
        <select className={select} value={voice.replies} onChange={event => void save({ replies: event.target.value as TelegramVoice['replies'] })}>
          {REPLIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </Row>
      <Row label="Speak with">
        <select className={select} disabled={silent} value={voice.speaker} onChange={event => void save({ speaker: event.target.value as TelegramVoice['speaker'] })}>
          <option value="local">This server</option>
          <option value="openrouter" disabled={!voice.openrouter}>OpenRouter</option>
        </select>
      </Row>
      <Row label="Spanish voice">
        <select className={select} disabled={silent} value={voice.voice_es} onChange={event => void save({ voice_es: event.target.value })}>
          {SPANISH.map(id => <option key={id} value={id}>{`${id} (${id.startsWith('F') ? 'female' : 'male'})`}</option>)}
        </select>
      </Row>
      <Row label="English voice">
        <select className={select} disabled={silent} value={voice.voice_en} onChange={event => void save({ voice_en: event.target.value })}>
          {ENGLISH.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </Row>
      <Row label="Speaking speed">
        <select className={select} disabled={silent} value={voice.speed} onChange={event => void save({ speed: Number(event.target.value) })}>
          {speeds.map(speed => <option key={speed} value={speed}>{speed === 1 ? '1× (natural)' : `${speed}×`}</option>)}
        </select>
      </Row>
      <p className="mb-1 text-[0.7rem] text-muted-foreground">
        OpenRouter and Groq are faster on small servers, but your audio or the reply text is sent to them, and they may charge you.
        If they fail, this server does the work.{!voice.openrouter && ' To use OpenRouter, add its connection in Models.'}
        {voice.speaker === 'openrouter' && ' OpenRouter speaks Spanish with its own voices, male or female as chosen above.'}
      </p>
      <p className="text-[0.7rem] text-muted-foreground">Long replies, and ones that are mostly code or tables, are only written. You can also ask your agent to change this.</p>
      {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
    </fieldset>
  )
}
