import { afterEach, describe, expect, it, vi } from 'vitest'

import { AVATAR_SIZE, AVATAR_UPLOAD_MAX_BYTES, clampView, coverScale, renderCrop, sourceRect, zoomAt } from './image-crop'

const V = 280

describe('crop geometry', () => {
  it('fills the square with the short side at the smallest zoom', () => {
    expect(coverScale(1000, 500, V)).toBeCloseTo(0.56)
    expect(coverScale(500, 1000, V)).toBeCloseTo(0.56)
  })

  it('never leaves empty edges', () => {
    // 1000×500 at 0.56 is 560×280: x may range from -280 to 0, y must be 0.
    expect(clampView({ scale: 0.56, x: 50, y: 20 }, 1000, 500, V)).toEqual({ scale: 0.56, x: 0, y: 0 })
    expect(clampView({ scale: 0.56, x: -900, y: -20 }, 1000, 500, V)).toEqual({ scale: 0.56, x: -280, y: 0 })
    // Zooming out past the cover scale snaps back to it.
    expect(clampView({ scale: 0.1, x: 0, y: 0 }, 1000, 500, V).scale).toBeCloseTo(0.56)
  })

  it('zooms around a fixed point', () => {
    const start = { scale: 0.56, x: -140, y: 0 }
    const zoomed = zoomAt(start, 1.12, V / 2, V / 2, 1000, 500, V)
    // The image point under the center stays under the center.
    expect((V / 2 - zoomed.x) / zoomed.scale).toBeCloseTo((V / 2 - start.x) / start.scale)
    expect((V / 2 - zoomed.y) / zoomed.scale).toBeCloseTo((V / 2 - start.y) / start.scale)
  })

  it('maps the view back to source pixels', () => {
    const rect = sourceRect({ scale: 0.56, x: -140, y: 0 }, V)
    expect(rect.sx).toBeCloseTo(250)
    expect(rect.sy).toBeCloseTo(0)
    expect(rect.size).toBeCloseTo(500)
  })
})

describe('renderCrop', () => {
  const drawImage = vi.fn()

  function mockCanvas(encode: (type: string, quality: number) => Blob | null) {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage, fillRect: vi.fn() } as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (callback, type, quality) {
      callback(encode(type ?? 'image/png', quality ?? 1))
    })
  }

  const blobOf = (type: string, bytes: number) => new Blob([new Uint8Array(bytes)], { type })

  afterEach(() => {
    vi.restoreAllMocks()
    drawImage.mockReset()
  })

  it('draws the crop into a square of at most the avatar size and prefers WebP', async () => {
    mockCanvas(type => blobOf(type, 40_000))
    // A 2000×1000 photo at its cover scale (0.28): the crop is 1000 source pixels.
    const file = await renderCrop({} as CanvasImageSource, { scale: 0.28, x: -140, y: 0 }, V)
    expect(file.type).toBe('image/webp')
    expect(file.name).toBe('avatar.webp')
    // 1000 source pixels are scaled down to AVATAR_SIZE.
    const [, sx, sy, sw, sh, dx, dy, dw, dh] = drawImage.mock.calls[0]
    expect([sx, sy, sw, sh].map(Math.round)).toEqual([500, 0, 1000, 1000])
    expect([dx, dy, dw, dh]).toEqual([0, 0, AVATAR_SIZE, AVATAR_SIZE])
  })

  it('does not upscale small crops', async () => {
    mockCanvas(type => blobOf(type, 10_000))
    // A 200 px source crop stays 200 px.
    await renderCrop({} as CanvasImageSource, { scale: 1.4, x: 0, y: 0 }, V)
    const [, , , sw, , , , dw, dh] = drawImage.mock.calls[0]
    expect(Math.round(sw)).toBe(200)
    expect([dw, dh]).toEqual([200, 200])
  })

  it('falls back to JPEG when the browser cannot encode WebP', async () => {
    // Browsers without WebP encoding silently return PNG.
    mockCanvas(type => (type === 'image/webp' ? blobOf('image/png', 300_000) : blobOf(type, 60_000)))
    const file = await renderCrop({} as CanvasImageSource, { scale: 0.56, x: -140, y: 0 }, V)
    expect(file.type).toBe('image/jpeg')
    expect(file.name).toBe('avatar.jpg')
  })

  it('lowers quality until the upload fits the budget', async () => {
    const qualities: number[] = []
    mockCanvas((type, quality) => {
      qualities.push(quality)
      return blobOf(type, quality > 0.7 ? AVATAR_UPLOAD_MAX_BYTES + 1 : 500_000)
    })
    const file = await renderCrop({} as CanvasImageSource, { scale: 0.56, x: -140, y: 0 }, V)
    expect(file.size).toBeLessThanOrEqual(AVATAR_UPLOAD_MAX_BYTES)
    expect(qualities).toEqual([0.9, 0.8, 0.7])
  })
})
