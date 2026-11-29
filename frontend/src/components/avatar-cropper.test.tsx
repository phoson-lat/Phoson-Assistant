import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AvatarCropDialog } from './avatar-cropper'

// jsdom cannot decode or draw images; stand in a 1000×500 photo and capture the crop.
const renderCrop = vi.fn(async () => new File(['x'], 'avatar.webp', { type: 'image/webp' }))
vi.mock('@/lib/image-crop', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/image-crop')>()),
  loadImage: vi.fn(async () => ({ image: { naturalWidth: 1000, naturalHeight: 500 }, url: 'blob:photo' })),
  renderCrop: (...args: unknown[]) => renderCrop(...(args as [])),
}))

const photo = new File(['png'], 'photo.png', { type: 'image/png' })

describe('AvatarCropDialog', () => {
  beforeEach(() => renderCrop.mockClear())

  it('starts centered at the smallest zoom that fills the square', async () => {
    render(<AvatarCropDialog file={photo} onCancel={() => {}} onSave={async () => {}} />)
    expect(screen.getByRole('dialog', { name: 'Crop your photo' })).toBeInTheDocument()
    expect(await screen.findByRole('slider', { name: 'Zoom' })).toHaveValue('1')
    fireEvent.click(screen.getByRole('button', { name: 'Save photo' }))
    await waitFor(() => expect(renderCrop).toHaveBeenCalled())
    // 1000×500 shown at 0.56 is 560×280, centered horizontally.
    expect(renderCrop).toHaveBeenCalledWith(expect.anything(), { scale: 0.56, x: -140, y: 0 }, 280)
  })

  it('moves with the keyboard and zooms with the slider', async () => {
    render(<AvatarCropDialog file={photo} onCancel={() => {}} onSave={async () => {}} />)
    const area = await screen.findByRole('group', { name: /crop area/i })
    await screen.findByRole('slider', { name: 'Zoom' })
    fireEvent.keyDown(area, { key: 'ArrowRight' })
    fireEvent.change(screen.getByRole('slider', { name: 'Zoom' }), { target: { value: '2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save photo' }))
    await waitFor(() => expect(renderCrop).toHaveBeenCalled())
    const [, view] = renderCrop.mock.calls[0] as unknown as [unknown, { scale: number; x: number; y: number }]
    expect(view.scale).toBeCloseTo(1.12)
    // Still covers the square after zooming.
    expect(view.x).toBeLessThanOrEqual(0)
    expect(view.x).toBeGreaterThanOrEqual(280 - 1000 * view.scale)
  })

  it('keeps the dialog open and shows the error when saving fails', async () => {
    const onSave = vi.fn(async () => {
      throw new Error('The image is larger than the server accepts.')
    })
    render(<AvatarCropDialog file={photo} onCancel={() => {}} onSave={onSave} />)
    await screen.findByRole('slider', { name: 'Zoom' })
    fireEvent.click(screen.getByRole('button', { name: 'Save photo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('larger than the server accepts')
    expect(screen.getByRole('dialog', { name: 'Crop your photo' })).toBeInTheDocument()
  })

  it('cancels', async () => {
    const onCancel = vi.fn()
    render(<AvatarCropDialog file={photo} onCancel={onCancel} onSave={async () => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalled()
  })
})
