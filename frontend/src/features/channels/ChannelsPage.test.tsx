import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { renderAt } from '@/test/render'
import ChannelsPage from './ChannelsPage'

type Reply = { status: number; body: unknown }
const ok = (body: unknown) => ({ status: 200, body })
const BOT = { username: 'phoson_test_bot', name: 'Phoson', url: 'https://t.me/phoson_test_bot' }

/** Answers by "METHOD path"; the last reply in a list repeats. */
function mockServer(routes: Record<string, Reply | Reply[]>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`
    const entry = routes[key]
    const reply = Array.isArray(entry) ? (entry.length > 1 ? entry.shift() : entry[0]) : entry
    if (!reply) throw new Error(`Unexpected request: ${key}`)
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const renderPage = () => renderAt('/channels', '/channels', <ChannelsPage />)

describe('ChannelsPage', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('shows web and Telegram channels', async () => {
    mockServer({ 'GET /api/telegram': ok({ bot: null, chat: null, listening: false }) })
    renderPage()
    expect(screen.getByRole('heading', { name: 'Web' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Telegram' })).toBeInTheDocument()
    expect(await screen.findByText('Not connected')).toBeInTheDocument()
    expect(screen.queryByText('WhatsApp')).not.toBeInTheDocument()
  })

  it('connects a bot from its BotFather token and says when it is refused', async () => {
    const fetchMock = mockServer({
      'GET /api/telegram': ok({ bot: null, chat: null, listening: false }),
      'PUT /api/telegram/bot': [{ status: 400, body: { detail: 'Telegram rejected this token.' } }, ok({ bot: BOT, chat: null, listening: true })],
    })
    renderPage()
    const form = await screen.findByRole('form', { name: 'Connect a Telegram bot' })
    const token = within(form).getByLabelText('Bot token')
    expect(token).toHaveAttribute('type', 'password')
    fireEvent.change(token, { target: { value: ' 123:bad ' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Connect bot' }))
    expect(await screen.findByText('Telegram rejected this token.')).toBeInTheDocument()
    fireEvent.click(within(form).getByRole('button', { name: 'Connect bot' }))
    expect(await screen.findByRole('link', { name: '@phoson_test_bot' })).toBeInTheDocument()
    expect(screen.getByText('Not linked')).toBeInTheDocument()
    const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT')!
    expect(JSON.parse(put[1]!.body as string)).toEqual({ token: '123:bad' })
  })

  it('saves each voice setting as it is changed', async () => {
    const voice = { input: true, replies: 'when_spoken', voice_es: 'F1', voice_en: 'af_heart', speed: 1.15, transcriber: 'local', speaker: 'local', openrouter: false, groq_key: false, transcription_model: '' }
    const status = { bot: BOT, chat: null, listening: true }
    const fetchMock = mockServer({
      'GET /api/telegram': ok({ ...status, voice }),
      'PATCH /api/telegram/voice': ok({ ...status, voice: { ...voice, speed: 1.3 } }),
    })
    renderPage()
    fireEvent.change(await screen.findByLabelText('Speaking speed'), { target: { value: '1.3' } })
    await waitFor(() => expect(screen.getByLabelText('Speaking speed')).toHaveValue('1.3'))
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ speed: 1.3 })
  })

  it('asks for a Groq key before transcribing with Groq', async () => {
    const voice = { input: true, replies: 'when_spoken', voice_es: 'F1', voice_en: 'af_heart', speed: 1.15, transcriber: 'local', speaker: 'local', openrouter: false, groq_key: false, transcription_model: '' }
    const status = { bot: BOT, chat: null, listening: true }
    const fetchMock = mockServer({
      'GET /api/telegram': ok({ ...status, voice }),
      'PATCH /api/telegram/voice': ok({ ...status, voice: { ...voice, transcriber: 'groq', groq_key: true } }),
      'GET /api/telegram/voice/models?provider=groq': ok(['whisper-large-v3']),
    })
    renderPage()
    fireEvent.change(await screen.findByLabelText('Transcribe with'), { target: { value: 'groq' } })
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false)
    fireEvent.change(screen.getByLabelText('Groq API key'), { target: { value: ' gsk_test ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }))
    expect(await screen.findByRole('button', { name: 'Remove Groq key' })).toBeInTheDocument()
    const call = fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ groq_key: 'gsk_test', transcriber: 'groq' })
    expect(await screen.findByRole('option', { name: 'whisper-large-v3' })).toBeInTheDocument()
  })

  it('links the chat with a one-time link and shows it once Start is pressed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mockServer({
      'GET /api/telegram': [ok({ bot: BOT, chat: null, listening: false }), ok({ bot: BOT, chat: null, listening: true }), ok({ bot: BOT, chat: { name: 'Ada (@ada)', linked_at: new Date().toISOString() }, listening: true })],
      'POST /api/telegram/link': ok({ url: 'https://t.me/phoson_test_bot?start=abc', expires_at: new Date(Date.now() + 600_000).toISOString() }),
      'DELETE /api/telegram/link': ok({ bot: BOT, chat: null, listening: true }),
    })
    renderPage()
    // No listener yet: the panel says nothing will arrive.
    expect(await screen.findByText(/listener is not running/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Link my Telegram' }))
    expect(await screen.findByRole('link', { name: 'Open in Telegram' })).toHaveAttribute('href', 'https://t.me/phoson_test_bot?start=abc')
    await act(async () => vi.advanceTimersByTimeAsync(3100))
    await act(async () => vi.advanceTimersByTimeAsync(3100))
    expect(await screen.findByText('Ada (@ada)')).toBeInTheDocument()
    expect(screen.getByText('Linked')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Open in Telegram' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Unlink account' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Link my Telegram' })).toBeInTheDocument())
  })
})
