import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { VoiceSection } from './VoiceSection'

const VOICE = { input: true, replies: 'when_spoken', voice_es: 'F1', voice_en: 'af_heart', speed: 1.15, transcriber: 'local', speaker: 'local', openrouter: false, groq_key: false, transcription_model: '', speech_model: '', speech_voice_es: '', speech_voice_en: '' }

function mockServer(saved: object) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = String(input).startsWith('/api/voice/models') ? ['whisper-large-v3'] : init?.method === 'PATCH' ? { ...VOICE, ...saved } : VOICE
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const patched = (fetchMock: ReturnType<typeof mockServer>) => fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(String(init?.body)))

afterEach(() => vi.unstubAllGlobals())

describe('VoiceSection', () => {
  it('saves each setting as it is changed, with or without a Telegram bot', async () => {
    const fetchMock = mockServer({ speed: 1.3 })
    render(<MemoryRouter><VoiceSection /></MemoryRouter>)
    fireEvent.change(await screen.findByLabelText('Speaking speed'), { target: { value: '1.3' } })
    await waitFor(() => expect(screen.getByLabelText('Speaking speed')).toHaveValue('1.3'))
    expect(patched(fetchMock)).toEqual([{ speed: 1.3 }])
  })

  it('offers the voices of the chosen speech model', async () => {
    const chosen = { ...VOICE, speaker: 'openrouter', openrouter: true, speech_model: 'acme/tts', speech_voice_es: 'ana', speech_voice_en: 'bob' }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(
      String(input) === '/api/voice/speech-models' ? [{ id: 'acme/tts', voices: ['ana', 'bob', 'eva'] }] : chosen,
    ), { headers: { 'Content-Type': 'application/json' } })))
    render(<MemoryRouter><VoiceSection /></MemoryRouter>)
    expect(await screen.findByLabelText('Speech model')).toHaveValue('acme/tts')
    await waitFor(() => expect(screen.getByLabelText('Spanish voice').querySelectorAll('option')).toHaveLength(3))
    expect(screen.getByLabelText('English voice')).toHaveValue('bob')
  })

  it('asks for a Groq key before transcribing with Groq', async () => {
    const fetchMock = mockServer({ transcriber: 'groq', groq_key: true })
    render(<MemoryRouter><VoiceSection /></MemoryRouter>)
    fireEvent.change(await screen.findByLabelText('Transcribe with'), { target: { value: 'groq' } })
    expect(patched(fetchMock)).toEqual([])
    fireEvent.change(screen.getByLabelText('Groq API key'), { target: { value: ' gsk_test ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    expect(await screen.findByRole('button', { name: 'Remove Groq key' })).toBeInTheDocument()
    expect(patched(fetchMock)).toEqual([{ groq_key: 'gsk_test', transcriber: 'groq' }])
    expect(await screen.findByRole('option', { name: 'whisper-large-v3' })).toBeInTheDocument()
  })
})
