import { useEffect, useRef, useState } from 'react'
import { Loader2, Mic, Square, Volume2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { ApiError, speakText, transcribeAudio } from '@/lib/api'

/* Voice in the chat: dictating a message and hearing a reply. */

const MAX_RECORDING_MS = 5 * 60 * 1000

const problem = (cause: unknown, fallback: string) => (cause instanceof ApiError ? cause.message : fallback)

/** Records from the microphone and hands back what was said, to be reviewed before sending. */
export function MicButton({ onText, onProblem, disabled }: { onText: (text: string) => void; onProblem: (message: string) => void; disabled?: boolean }) {
  const [state, setState] = useState<'idle' | 'recording' | 'working'>('idle')
  const recorder = useRef<MediaRecorder | null>(null)
  const limit = useRef<number | undefined>(undefined)
  const gone = useRef(false)
  // Browsers only give the microphone to pages served over HTTPS or from localhost.
  const supported = typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)

  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      window.clearTimeout(limit.current)
      if (recorder.current?.state === 'recording') recorder.current.stop()
    }
  }, [])

  async function start() {
    onProblem('')
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      return onProblem('The microphone is not available. Allow it for this site and try again.')
    }
    const chunks: Blob[] = []
    const next = new MediaRecorder(stream)
    next.ondataavailable = event => chunks.push(event.data)
    next.onstop = async () => {
      window.clearTimeout(limit.current)
      stream.getTracks().forEach(track => track.stop())
      if (gone.current) return
      setState('working')
      try {
        const { text } = await transcribeAudio(new Blob(chunks, { type: next.mimeType || 'audio/webm' }))
        if (gone.current) return
        if (text) onText(text)
        else onProblem('No words were heard in that recording.')
      } catch (cause) {
        onProblem(problem(cause, 'Could not transcribe that recording.'))
      } finally {
        setState('idle')
      }
    }
    recorder.current = next
    next.start()
    setState('recording')
    limit.current = window.setTimeout(() => next.state === 'recording' && next.stop(), MAX_RECORDING_MS)
  }

  const label = !supported ? 'Voice input needs HTTPS or localhost' : state === 'recording' ? 'Stop recording' : state === 'working' ? 'Transcribing…' : 'Dictate a message'
  return (
    <Button
      variant="ghost"
      size="icon"
      type="button"
      className={state === 'recording' ? 'size-8 shrink-0 text-danger' : 'size-8 shrink-0 text-muted-foreground'}
      aria-label={label}
      title={label}
      aria-pressed={state === 'recording'}
      disabled={!supported || state === 'working' || (disabled && state === 'idle')}
      onClick={() => (state === 'recording' ? recorder.current?.stop() : void start())}
    >
      {state === 'working' ? <Loader2 className="size-4 animate-spin" /> : state === 'recording' ? <Square className="size-3.5 fill-current" /> : <Mic className="size-4" />}
    </Button>
  )
}

// One reply is heard at a time.
let stopCurrent: (() => void) | null = null

/** Reads a reply aloud, piece by piece, making the next one while the current one plays. */
export function ReadAloud({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'loading' | 'playing'>('idle')
  const [error, setError] = useState('')
  const session = useRef<(() => void) | null>(null)

  useEffect(() => () => session.current?.(), [])

  async function play() {
    stopCurrent?.()
    setError('')
    setState('loading')
    let stopped = false
    let audio: HTMLAudioElement | null = null
    let finish: (() => void) | null = null
    const stop = () => {
      stopped = true
      audio?.pause()
      finish?.()
      setState('idle')
      if (stopCurrent === stop) stopCurrent = null
    }
    stopCurrent = session.current = stop
    try {
      let next = speakText(text, 0)
      for (let part = 0; !stopped; part++) {
        const reply = await next
        if (stopped) return
        if (!reply.audio) {
          if (part === 0) setError('There is nothing to read aloud in this reply.')
          break
        }
        const last = part + 1 >= reply.parts
        if (!last) {
          next = speakText(text, part + 1)
          next.catch(() => {})
        }
        const url = URL.createObjectURL(reply.audio)
        try {
          audio = new Audio(url)
          setState('playing')
          await new Promise<void>((resolve, reject) => {
            finish = resolve
            audio!.onended = () => resolve()
            audio!.onerror = () => reject(new Error('playback'))
            audio!.play().catch(reject)
          })
        } finally {
          URL.revokeObjectURL(url)
        }
        if (last) break
      }
    } catch (cause) {
      if (!stopped) setError(problem(cause, 'This browser could not play the audio.'))
    }
    if (!stopped) stop()
  }

  const busy = state !== 'idle'
  const label = state === 'loading' ? 'Preparing audio… (stop)' : busy ? 'Stop reading' : 'Read aloud'
  return (
    <>
      <button
        type="button"
        onClick={() => (busy ? session.current?.() : void play())}
        title={label}
        aria-label={label}
        className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors dashboard-hover hover:text-foreground"
      >
        {state === 'loading' ? <Loader2 className="size-3.5 animate-spin" /> : busy ? <Square className="size-3 fill-current" /> : <Volume2 className="size-3.5" />}
      </button>
      {error && <span role="alert" className="text-[0.65rem] text-danger">{error}</span>}
    </>
  )
}
