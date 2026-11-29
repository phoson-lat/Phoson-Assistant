/*
 * Square cropping for profile photos. The crop is re-encoded in the browser so
 * the upload always fits what the server accepts, whatever the source photo was.
 */

/** Side of the uploaded square. Large enough for any avatar size the UI shows (64 px at 3x DPR is 192). */
export const AVATAR_SIZE = 512

/**
 * Upload budget. The server accepts 5 MB, but the reverse proxy's default body
 * limit is 1 MB; a 512 px WebP or JPEG is typically 20-150 KB, far below both.
 */
export const AVATAR_UPLOAD_MAX_BYTES = 1024 * 1024

/** Largest source file we try to decode, to keep huge camera files from stalling the tab. */
export const AVATAR_SOURCE_MAX_BYTES = 25 * 1024 * 1024

export type CropView = {
  /** Image scale relative to its natural size. */
  scale: number
  /** Image top-left corner relative to the square viewport, in viewport pixels (always <= 0). */
  x: number
  y: number
}

/** Smallest scale at which the image still covers the whole square. */
export const coverScale = (width: number, height: number, viewport: number) => viewport / Math.min(width, height)

/** Keeps the image covering the viewport: no empty edges at any zoom. */
export function clampView(view: CropView, width: number, height: number, viewport: number): CropView {
  const scale = Math.max(view.scale, coverScale(width, height, viewport))
  const minX = viewport - width * scale
  const minY = viewport - height * scale
  return { scale, x: Math.min(0, Math.max(minX, view.x)), y: Math.min(0, Math.max(minY, view.y)) }
}

/** Zooms to `scale` keeping the viewport point (px, py) fixed on the same image point. */
export function zoomAt(view: CropView, scale: number, px: number, py: number, width: number, height: number, viewport: number): CropView {
  const imageX = (px - view.x) / view.scale
  const imageY = (py - view.y) / view.scale
  return clampView({ scale, x: px - imageX * scale, y: py - imageY * scale }, width, height, viewport)
}

/** The crop in source-image pixels. */
export function sourceRect(view: CropView, viewport: number) {
  const size = viewport / view.scale
  // `+ 0` turns -0 into 0 when the image sits at the top-left edge.
  return { sx: -view.x / view.scale + 0, sy: -view.y / view.scale + 0, size }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number) {
  return new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality))
}

/**
 * Draws the crop into a square canvas and encodes it. Prefers WebP; browsers that
 * cannot encode it (they silently return PNG) get JPEG. Lowers quality until the
 * result fits the upload budget.
 */
export async function renderCrop(image: CanvasImageSource, view: CropView, viewport: number): Promise<File> {
  const { sx, sy, size } = sourceRect(view, viewport)
  // Never upscale a small crop; never go below a usable size.
  const output = Math.max(64, Math.min(AVATAR_SIZE, Math.round(size)))
  const canvas = document.createElement('canvas')
  canvas.width = output
  canvas.height = output
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot prepare the photo.')
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  // Transparent PNGs would otherwise turn black in JPEG.
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, output, output)
  context.drawImage(image, sx, sy, size, size, 0, 0, output, output)

  for (const quality of [0.9, 0.8, 0.7, 0.6, 0.5]) {
    let blob = await toBlob(canvas, 'image/webp', quality)
    if (!blob || blob.type !== 'image/webp') blob = await toBlob(canvas, 'image/jpeg', quality)
    if (!blob) break
    if (blob.size <= AVATAR_UPLOAD_MAX_BYTES) {
      const extension = blob.type === 'image/webp' ? 'webp' : 'jpg'
      return new File([blob], `avatar.${extension}`, { type: blob.type })
    }
  }
  throw new Error('Could not make the photo small enough to upload.')
}

/** Decodes a picked file; rejects anything the browser cannot read as an image. */
export function loadImage(file: File): Promise<{ image: HTMLImageElement; url: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => resolve({ image, url })
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('This file is not an image this browser can read.'))
    }
    image.src = url
  })
}
