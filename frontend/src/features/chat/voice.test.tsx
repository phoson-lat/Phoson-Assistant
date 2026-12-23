import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MicButton, ReadAloud } from './voice'

afterEach(() => vi.unstubAllGlobals())

describe('chat voice', () => {
  it('says why the microphone cannot be used', () => {
    render(<MicButton onText={() => {}} onProblem={() => {}} />)
    expect(screen.getByRole('button', { name: 'Voice input needs HTTPS or localhost' })).toBeDisabled()
  })

  it('records, then hands back the words', async () => {
    class Recorder {
      state = 'inactive'
      mimeType = 'audio/webm'
      ondataavailable: (event: { data: Blob }) => void = () => {}
      onstop: () => void = () => {}
      start() { this.state = 'recording' }
      stop() {
        this.state = 'inactive'
        this.ondataavailable({ data: new Blob(['sound']) })
        this.onstop()
      }
    }
    vi.stubGlobal('MediaRecorder', Recorder)
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [] }) } })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ text: 'status?', language: 'en' }), { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const onText = vi.fn()
    render(<MicButton onText={onText} onProblem={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Dictate a message' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Stop recording' }))
    await waitFor(() => expect(onText).toHaveBeenCalledWith('status?'))
    Reflect.deleteProperty(navigator, 'mediaDevices')
  })

  it('reads every part of a reply in order', async () => {
    const played: string[] = []
    class Player {
      onended: () => void = () => {}
      onerror: () => void = () => {}
      constructor(public url: string) {}
      pause() {}
      async play() {
        played.push(this.url)
        queueMicrotask(() => this.onended())
      }
    }
    vi.stubGlobal('Audio', Player)
    let made = 0
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => `blob:${made++}`, revokeObjectURL: () => {} }))
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(new Blob(['ogg']), { headers: { 'X-Voice-Parts': '2' } }))
    vi.stubGlobal('fetch', fetchMock)
    render(<ReadAloud text="One. Two." />)
    fireEvent.click(screen.getByRole('button', { name: 'Read aloud' }))
    await waitFor(() => expect(played).toEqual(['blob:0', 'blob:1']))
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).part)).toEqual([0, 1])
  })
})
