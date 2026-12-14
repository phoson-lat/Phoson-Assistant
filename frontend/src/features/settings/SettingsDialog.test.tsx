import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ThemeProvider } from 'next-themes'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { SessionValue } from '@/lib/session'
import { StaticSession } from '@/test/render'
import { SettingsDialog, SettingsRedirect } from './SettingsDialog'

// jsdom cannot decode or draw images: stand in a decoded photo and an encoded square crop.
vi.mock('@/lib/image-crop', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/image-crop')>()),
  loadImage: vi.fn(async () => ({ image: { naturalWidth: 800, naturalHeight: 600 }, url: 'blob:photo' })),
  renderCrop: vi.fn(async () => new File(['webp'], 'avatar.webp', { type: 'image/webp' })),
}))

type Reply = { status: number; body: unknown }

const PREFS = { language: 'en', timezone: 'Europe/Madrid', notifications: { enabled: true, quiet_hours: { start: '22:00:00', end: '07:00:00' } } }

/** Answers by "METHOD path"; records every call. Unlisted requests fail the test. */
function mockServer(routes: Record<string, Reply | Reply[]>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${String(input)}`
    const entry = routes[key]
    const reply = Array.isArray(entry) ? entry.shift() : entry
    if (!reply) throw new Error(`Unexpected request: ${key}`)
    return new Response(reply.status === 204 ? null : JSON.stringify(reply.body), { status: reply.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

const bodyOf = (fetchMock: ReturnType<typeof mockServer>, key: string) => {
  const call = fetchMock.mock.calls.find(([input, init]) => `${init?.method ?? 'GET'} ${String(input)}` === key)
  return call?.[1]?.body
}

/** Opens the modal at a section: `/settings/notifications` renders `/chat?settings=notifications`. */
function renderSettings(path: string, session: Partial<SessionValue> = {}) {
  const [, , section] = path.split('/')
  const url = path.startsWith('/settings/') && section !== 'profile' ? `/chat?settings=${section}` : path === '/settings' ? '/chat?settings=account' : path
  return render(
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <MemoryRouter initialEntries={[url]}>
        <StaticSession value={session}>
          <Routes>
            <Route path="/settings/:section" element={<SettingsRedirect />} />
            <Route path="*" element={<SettingsDialog />} />
          </Routes>
        </StaticSession>
      </MemoryRouter>
    </ThemeProvider>,
  )
}

const sectionButton = (name: string) => within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name })

const card = (name: string) => screen.getByRole('form', { name })

describe('SettingsDialog', () => {
  beforeEach(() => vi.unstubAllGlobals())
  afterEach(() => vi.unstubAllGlobals())

  describe('account', () => {
    it('opens by default with the signed-in profile and saved preferences', async () => {
      mockServer({ 'GET /api/users/me/preferences': { status: 200, body: PREFS } })
      renderSettings('/settings')
      expect(sectionButton('Account')).toHaveAttribute('aria-current', 'page')
      expect(screen.getByLabelText('Display name')).toHaveValue('Administrator')
      expect(screen.getByLabelText('Email')).toHaveValue('admin@example.org')
      expect(await screen.findByRole('combobox', { name: 'Time zone' })).toHaveTextContent('Europe/Madrid')
    })

    it('saves only the changed profile fields and updates the session', async () => {
      const updateUser = vi.fn()
      const fetchMock = mockServer({
        'GET /api/users/me/preferences': { status: 200, body: PREFS },
        'PATCH /api/users/me': { status: 200, body: { display_name: 'Alex', email: 'admin@example.org', phone: null } },
      })
      renderSettings('/settings/account', { updateUser })
      const save = within(card('Profile')).getByRole('button', { name: 'Save changes' })
      expect(save).toBeDisabled()
      fireEvent.change(screen.getByLabelText('Display name'), { target: { value: '  Alex ' } })
      fireEvent.click(save)
      expect(await within(card('Profile')).findByText('Saved')).toBeInTheDocument()
      expect(JSON.parse(bodyOf(fetchMock, 'PATCH /api/users/me') as string)).toEqual({ display_name: 'Alex' })
      expect(updateUser).toHaveBeenCalledWith({ display_name: 'Alex', email: 'admin@example.org', phone: null })
    })

    it('shows an email conflict next to the field', async () => {
      mockServer({
        'GET /api/users/me/preferences': { status: 200, body: PREFS },
        'PATCH /api/users/me': { status: 409, body: { detail: 'Email address is already in use' } },
      })
      renderSettings('/settings/account')
      fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'taken@example.org' } })
      fireEvent.click(within(card('Profile')).getByRole('button', { name: 'Save changes' }))
      expect(await screen.findByText('Another account already uses this email address.')).toBeInTheDocument()
      expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true')
    })

    it('validates the profile before sending anything', () => {
      const fetchMock = mockServer({ 'GET /api/users/me/preferences': { status: 200, body: PREFS } })
      renderSettings('/settings/account')
      fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'not-an-email' } })
      fireEvent.change(screen.getByLabelText('Phone (optional)'), { target: { value: 'call me' } })
      fireEvent.click(within(card('Profile')).getByRole('button', { name: 'Save changes' }))
      expect(screen.getByText('Enter a valid email address.')).toBeInTheDocument()
      expect(screen.getByText(/digits and/)).toBeInTheDocument()
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('switches to the device time zone and saves it', async () => {
      const device = Intl.DateTimeFormat().resolvedOptions().timeZone
      const prefs = { ...PREFS, timezone: device === 'Pacific/Fiji' ? 'Europe/Madrid' : 'Pacific/Fiji' }
      const fetchMock = mockServer({
        'GET /api/users/me/preferences': { status: 200, body: prefs },
        'PATCH /api/users/me/preferences': { status: 200, body: { ...prefs, timezone: device } },
      })
      renderSettings('/settings/account')
      fireEvent.click(await screen.findByRole('button', { name: /use this device's time zone/i }))
      fireEvent.click(within(card('Language & region')).getByRole('button', { name: 'Save changes' }))
      expect(await within(card('Language & region')).findByText('Saved')).toBeInTheDocument()
      expect(JSON.parse(bodyOf(fetchMock, 'PATCH /api/users/me/preferences') as string)).toEqual({ timezone: device })
    })

    it('crops the photo before uploading it, then refreshes it', async () => {
      const reloadAvatar = vi.fn(async () => {})
      const fetchMock = mockServer({
        'GET /api/users/me/preferences': { status: 200, body: PREFS },
        'POST /api/users/me/avatar': { status: 204, body: null },
      })
      renderSettings('/settings/account', { reloadAvatar })
      const input = screen.getByLabelText('Profile photo file')

      fireEvent.change(input, { target: { files: [new File(['text'], 'notes.txt', { type: 'text/plain' })] } })
      expect(screen.getByRole('alert')).toHaveTextContent('Choose an image file.')

      fireEvent.change(input, { target: { files: [new File(['heic'], 'photo.heic', { type: 'image/heic' })] } })
      expect(await screen.findByRole('dialog', { name: 'Crop your photo' })).toBeInTheDocument()
      await screen.findByRole('slider', { name: 'Zoom' })
      fireEvent.click(screen.getByRole('button', { name: 'Save photo' }))

      await waitFor(() => expect(reloadAvatar).toHaveBeenCalledOnce())
      expect(screen.queryByRole('dialog', { name: 'Crop your photo' })).not.toBeInTheDocument()
      // The upload is the re-encoded square, not the original file.
      const uploaded = (bodyOf(fetchMock, 'POST /api/users/me/avatar') as FormData).get('file') as File
      expect(uploaded.name).toBe('avatar.webp')
      expect(uploaded.type).toBe('image/webp')
    })

    it('asks for sign-in in the development preview', () => {
      const fetchMock = mockServer({})
      renderSettings('/settings/account', { user: null, preview: true })
      expect(screen.getByText(/sign in to manage your account/i)).toBeInTheDocument()
      expect(fetchMock).not.toHaveBeenCalled()
    })
  })

  describe('security', () => {
    it('checks the new password on the client', () => {
      mockServer({ 'GET /api/users/me/preferences': { status: 200, body: PREFS } })
      renderSettings('/settings/security')
      fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'old-password-123' } })
      fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'short' } })
      fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'other' } })
      fireEvent.click(screen.getByRole('button', { name: 'Change password' }))
      expect(screen.getByText('Use at least 12 characters.')).toBeInTheDocument()
      expect(screen.getByText('Passwords do not match.')).toBeInTheDocument()
    })

    it('reports a wrong current password', async () => {
      mockServer({
        'GET /api/users/me/preferences': { status: 200, body: PREFS },
        'POST /api/users/me/password': { status: 400, body: { detail: 'Current password is incorrect' } },
      })
      renderSettings('/settings/security')
      fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'wrong-password-1' } })
      fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a-brand-new-passphrase' } })
      fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'a-brand-new-passphrase' } })
      fireEvent.click(screen.getByRole('button', { name: 'Change password' }))
      expect(await screen.findByText('Current password is incorrect.')).toBeInTheDocument()
    })

    it('signs out without revoking again after the server changes the password', async () => {
      const signOut = vi.fn(async () => {})
      const fetchMock = mockServer({
        'GET /api/users/me/preferences': { status: 200, body: PREFS },
        'POST /api/users/me/password': { status: 204, body: null },
      })
      renderSettings('/settings/security', { signOut })
      fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'old-password-123' } })
      fireEvent.change(screen.getByLabelText('New password'), { target: { value: 'a-brand-new-passphrase' } })
      fireEvent.change(screen.getByLabelText('Confirm new password'), { target: { value: 'a-brand-new-passphrase' } })
      fireEvent.click(screen.getByRole('button', { name: 'Change password' }))
      await waitFor(() => expect(signOut).toHaveBeenCalledWith(expect.objectContaining({ revoke: false })))
      expect(JSON.parse(bodyOf(fetchMock, 'POST /api/users/me/password') as string)).toEqual({
        current_password: 'old-password-123',
        new_password: 'a-brand-new-passphrase',
      })
    })
  })

  describe('notifications', () => {
    it('loads quiet hours and turns them off', async () => {
      const fetchMock = mockServer({
        'GET /api/users/me/preferences': { status: 200, body: PREFS },
        'PATCH /api/users/me/preferences': { status: 200, body: { ...PREFS, notifications: { enabled: true, quiet_hours: null } } },
      })
      renderSettings('/settings/notifications')
      expect(await screen.findByLabelText('From')).toHaveValue('22:00')
      expect(screen.getByText(/spans midnight/i)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('switch', { name: 'Quiet hours' }))
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      expect(await screen.findByText('Saved')).toBeInTheDocument()
      expect(JSON.parse(bodyOf(fetchMock, 'PATCH /api/users/me/preferences') as string)).toEqual({ notifications: { enabled: true, quiet_hours: null } })
    })

    it('rejects quiet hours that start and end at the same time', async () => {
      const fetchMock = mockServer({ 'GET /api/users/me/preferences': { status: 200, body: PREFS } })
      renderSettings('/settings/notifications')
      fireEvent.change(await screen.findByLabelText('To'), { target: { value: '22:00' } })
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      expect(screen.getByRole('alert')).toHaveTextContent('Start and end must be different.')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('offers a retry when preferences fail to load', async () => {
      mockServer({ 'GET /api/users/me/preferences': [{ status: 500, body: { detail: 'Database unavailable' } }, { status: 200, body: PREFS }] })
      renderSettings('/settings/notifications')
      expect(await screen.findByRole('alert')).toHaveTextContent('Database unavailable')
      fireEvent.click(screen.getByRole('button', { name: /try again/i }))
      expect(await screen.findByLabelText('From')).toBeInTheDocument()
    })
  })

  describe('other sections', () => {
    beforeEach(() => {
      mockServer({ 'GET /api/users/me/preferences': { status: 200, body: PREFS } })
    })

    it('switches the real theme from the appearance section', () => {
      renderSettings('/settings/appearance')
      fireEvent.click(screen.getByRole('radio', { name: 'Light' }))
      expect(document.documentElement).toHaveClass('light')
      expect(screen.getByRole('radio', { name: 'Light' })).toHaveAttribute('aria-checked', 'true')
    })

    it('loads and saves real autonomy settings when signed in', async () => {
      const defaults = { default_level: 2, require_approval_sensitive: true, paused_all: false, monthly_token_budget: null, monthly_cost_limit_usd: null }
      const fetchMock = mockServer({
        'GET /api/users/me/preferences': { status: 200, body: PREFS },
        'GET /api/users/me/autonomy': { status: 200, body: defaults },
        'PATCH /api/users/me/autonomy': { status: 200, body: { ...defaults, paused_all: true } },
      })
      renderSettings('/settings/autonomy')
      expect(screen.queryByText(/not connected to the server yet/i)).not.toBeInTheDocument()
      fireEvent.click(await screen.findByRole('switch', { name: 'Pause all agents' }))
      expect(screen.getByRole('status')).toHaveTextContent(/All agents are paused/)
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      expect(await screen.findByText('Autonomy settings saved.')).toBeInTheDocument()
      expect(JSON.parse(bodyOf(fetchMock, 'PATCH /api/users/me/autonomy') as string)).toMatchObject({ paused_all: true })
    })

    it('loads and saves server settings from the Server section', async () => {
      const initial = { ollama_allowlist: [], vllm_allowlist: [], version_repo: '', sandbox_enabled: false, sandbox_allow_root: false, updated_at: null }
      const fetchMock = mockServer({
        'GET /api/users/me/preferences': { status: 200, body: PREFS },
        'GET /api/admin/settings': { status: 200, body: initial },
        'GET /api/admin/sandbox/status': { status: 200, body: { enabled: false, allow_root: false, url_configured: false, secret_configured: false, reachable: null } },
        'PATCH /api/admin/settings': { status: 200, body: { ...initial, ollama_allowlist: ['http://127.0.0.1:11434'], sandbox_enabled: true } },
      })
      renderSettings('/settings/server')
      const allowlist = await screen.findByLabelText('Ollama allowlist')
      fireEvent.change(allowlist, { target: { value: 'http://127.0.0.1:11434' } })
      fireEvent.click(screen.getByRole('switch', { name: 'Enable sandbox tool' }))
      fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
      expect(await screen.findByText('Server settings saved.')).toBeInTheDocument()
      expect(JSON.parse(bodyOf(fetchMock, 'PATCH /api/admin/settings') as string)).toMatchObject({
        ollama_allowlist: ['http://127.0.0.1:11434'],
        sandbox_enabled: true,
      })
    })

    it('requires password and confirmation before enabling sandbox root', async () => {
      const initial = { ollama_allowlist: [], vllm_allowlist: [], version_repo: '', sandbox_enabled: true, sandbox_allow_root: false, updated_at: null }
      const fetchMock = mockServer({
        'GET /api/users/me/preferences': { status: 200, body: PREFS },
        'GET /api/admin/settings': { status: 200, body: initial },
        'GET /api/admin/sandbox/status': { status: 200, body: { enabled: true, allow_root: false, url_configured: true, secret_configured: true, reachable: true } },
        'PATCH /api/admin/settings': { status: 200, body: { ...initial, sandbox_allow_root: true } },
      })
      renderSettings('/settings/server')
      await screen.findByLabelText('Ollama allowlist')
      fireEvent.click(screen.getByRole('switch', { name: 'Allow root execution in sandbox' }))
      const save = screen.getByRole('button', { name: 'Save changes' })
      expect(save).toBeDisabled()
      fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'correct horse battery staple' } })
      expect(save).toBeDisabled()
      fireEvent.click(screen.getByRole('checkbox'))
      expect(save).not.toBeDisabled()
      fireEvent.click(save)
      expect(await screen.findByText('Server settings saved.')).toBeInTheDocument()
      expect(JSON.parse(bodyOf(fetchMock, 'PATCH /api/admin/settings') as string)).toMatchObject({
        sandbox_allow_root: true,
        current_password: 'correct horse battery staple',
        confirm_allow_root: true,
      })
    })

    it('opens old /settings links as the modal, mapping the former profile section to the account', () => {
      renderSettings('/settings/profile')
      expect(screen.getByRole('dialog', { name: 'Settings' })).toBeInTheDocument()
      expect(sectionButton('Account')).toHaveAttribute('aria-current', 'page')
    })

    it('switches sections from the list and closes from the footer', () => {
      renderSettings('/settings/appearance')
      fireEvent.click(sectionButton('About'))
      expect(sectionButton('About')).toHaveAttribute('aria-current', 'page')
      expect(screen.getByRole('heading', { name: 'About' })).toBeInTheDocument()
      // Both the corner X and the footer button close it; use the footer one.
      fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!)
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })
})
