import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Minus, Plus, RotateCcw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { clampView, coverScale, loadImage, renderCrop, zoomAt, type CropView } from '@/lib/image-crop'
import { ErrorText } from '@/components/ui/error-text'
import { Spinner } from '@/components/ui/spinner'

/** Side of the on-screen crop square, in CSS pixels; fits a 390 px phone inside the dialog. */
const VIEWPORT = 280
const MAX_ZOOM = 4
const KEY_STEP = 12

type Loaded = { image: HTMLImageElement; url: string; width: number; height: number }

/**
 * Lets people frame a square crop of `file`: drag to move, wheel or slider to zoom,
 * arrow keys and +/- from the keyboard. The circle shows how the avatar will look.
 */
export function AvatarCropDialog({ file, onCancel, onSave }: { file: File | null; onCancel: () => void; onSave: (cropped: File) => Promise<void> }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [view, setView] = useState<CropView | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<{ pointer: number; startX: number; startY: number; x: number; y: number } | null>(null)

  // Decode the picked file and start centered at the smallest zoom that fills the square.
  useEffect(() => {
    setLoaded(null)
    setView(null)
    setError('')
    if (!file) return
    let cancelled = false
    let url: string | null = null
    loadImage(file)
      .then(result => {
        url = result.url
        if (cancelled) return URL.revokeObjectURL(result.url)
        const width = result.image.naturalWidth
        const height = result.image.naturalHeight
        const scale = coverScale(width, height, VIEWPORT)
        setLoaded({ ...result, width, height })
        setView({ scale, x: (VIEWPORT - width * scale) / 2, y: (VIEWPORT - height * scale) / 2 })
      })
      .catch((cause: unknown) => !cancelled && setError(cause instanceof Error ? cause.message : 'Could not read the image.'))
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [file])

  const minScale = loaded ? coverScale(loaded.width, loaded.height, VIEWPORT) : 1
  const zoom = view ? view.scale / minScale : 1

  const setZoom = useCallback(
    (next: number, px = VIEWPORT / 2, py = VIEWPORT / 2) => {
      if (!loaded) return
      const clamped = Math.min(MAX_ZOOM, Math.max(1, next))
      setView(current => current && zoomAt(current, clamped * minScale, px, py, loaded.width, loaded.height, VIEWPORT))
    },
    [loaded, minScale],
  )

  const move = useCallback(
    (dx: number, dy: number) => {
      if (!loaded) return
      setView(current => current && clampView({ ...current, x: current.x + dx, y: current.y + dy }, loaded.width, loaded.height, VIEWPORT))
    },
    [loaded],
  )

  // Wheel zoom needs a non-passive listener to keep the page from scrolling.
  useEffect(() => {
    const element = frame.current
    if (!element) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const box = element.getBoundingClientRect()
      setZoom(zoom * Math.exp(-event.deltaY * 0.002), event.clientX - box.left, event.clientY - box.top)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [setZoom, zoom, loaded])

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!view) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    drag.current = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY, x: view.x, y: view.y }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current
    if (!start || start.pointer !== event.pointerId || !loaded) return
    setView(current => current && clampView({ ...current, x: start.x + event.clientX - start.startX, y: start.y + event.clientY - start.startY }, loaded.width, loaded.height, VIEWPORT))
  }

  function onPointerUp(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer === event.pointerId) drag.current = null
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const actions: Record<string, () => void> = {
      ArrowLeft: () => move(KEY_STEP, 0),
      ArrowRight: () => move(-KEY_STEP, 0),
      ArrowUp: () => move(0, KEY_STEP),
      ArrowDown: () => move(0, -KEY_STEP),
      '+': () => setZoom(zoom + 0.1),
      '=': () => setZoom(zoom + 0.1),
      '-': () => setZoom(zoom - 0.1),
    }
    const action = actions[event.key]
    if (!action) return
    event.preventDefault()
    action()
  }

  function reset() {
    if (!loaded) return
    setView({ scale: minScale, x: (VIEWPORT - loaded.width * minScale) / 2, y: (VIEWPORT - loaded.height * minScale) / 2 })
  }

  async function save() {
    if (!loaded || !view) return
    setSaving(true)
    setError('')
    try {
      await onSave(await renderCrop(loaded.image, view, VIEWPORT))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save the photo.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={file !== null} onOpenChange={open => !open && !saving && onCancel()}>
      <DialogContent className="max-w-sm gap-0 p-0 sm:max-w-sm">
        <DialogHeader className="px-5 py-4 text-left">
          <DialogTitle className="text-base">Crop your photo</DialogTitle>
          <DialogDescription className="text-xs">Drag to frame it and zoom to fit. It is saved as a square and shown as a circle.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col items-center gap-4 px-5 pb-5">
          <div
            ref={frame}
            role="group"
            tabIndex={0}
            aria-label="Crop area. Drag or use the arrow keys to move the photo; use plus and minus to zoom."
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onKeyDown={onKeyDown}
            className="relative shrink-0 cursor-grab touch-none select-none overflow-hidden rounded-lg bg-[var(--phoson-surface-2)] outline-none focus-visible:ring-2 focus-visible:ring-violet active:cursor-grabbing"
            style={{ width: VIEWPORT, height: VIEWPORT }}
          >
            {loaded && view ? (
              <img
                src={loaded.url}
                alt=""
                draggable={false}
                className="pointer-events-none absolute max-w-none"
                style={{ left: view.x, top: view.y, width: loaded.width * view.scale, height: loaded.height * view.scale }}
              />
            ) : (
              !error && (
                <div role="status" className="absolute inset-0 grid place-items-center text-xs text-muted-foreground">
                  <Spinner className="size-4" />
                  <span className="sr-only">Loading photo…</span>
                </div>
              )
            )}
            {/* Dim everything outside the circle the avatar will show. */}
            <div className="pointer-events-none absolute inset-0 rounded-full shadow-[0_0_0_9999px_rgba(0,0,0,0.5)] ring-1 ring-white/70" aria-hidden />
          </div>

          <div className="flex w-full items-center gap-2" style={{ maxWidth: VIEWPORT }}>
            <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" aria-label="Zoom out" disabled={!view || zoom <= 1} onClick={() => setZoom(zoom - 0.25)}>
              <Minus className="size-3.5" />
            </Button>
            <input
              type="range"
              min={1}
              max={MAX_ZOOM}
              step={0.01}
              value={zoom}
              disabled={!view}
              aria-label="Zoom"
              onChange={event => setZoom(Number(event.target.value))}
              className="h-1 min-w-0 flex-1 cursor-pointer accent-violet"
            />
            <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" aria-label="Zoom in" disabled={!view || zoom >= MAX_ZOOM} onClick={() => setZoom(zoom + 0.25)}>
              <Plus className="size-3.5" />
            </Button>
            <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0" aria-label="Reset crop" title="Reset" disabled={!view} onClick={reset}>
              <RotateCcw className="size-3.5" />
            </Button>
          </div>

          {error && (
            <ErrorText className="w-full text-center">
              {error}
            </ErrorText>
          )}
        </div>

        <DialogFooter className="border-t border-hairline px-5 py-3">
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" size="sm" disabled={!view || saving} onClick={() => void save()}>
            {saving && <Spinner />}
            {saving ? 'Saving…' : 'Save photo'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
