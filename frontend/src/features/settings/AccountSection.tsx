import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { ImageUp, RotateCw } from 'lucide-react'

import { AvatarCropDialog } from '@/components/avatar-cropper'
import { UserAvatar } from '@/components/user-avatar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { ApiError, updateProfile, uploadAvatar, type SessionUser } from '@/lib/api'
import { AVATAR_SOURCE_MAX_BYTES } from '@/lib/image-crop'
import { useSession } from '@/lib/session'
import { ErrorText } from '@/components/ui/error-text'
import { Spinner } from '@/components/ui/spinner'
import { Field, SettingsCard, SettingsGroups, SimpleSelect, invalidProps, useSave } from './controls'
import { deviceTimeZone, languageOptions, timeZoneOptions, type PreferencesState } from './preferences'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_PATTERN = /^[0-9+\-(). ]{3,32}$/

/* ── Photo ──────────────────────────────────────────────────────────────── */

function avatarError(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 413) return 'The image is larger than the server accepts.'
    if (error.status === 400) return 'Use a valid JPEG, PNG or WebP image up to 4096 × 4096 pixels.'
    return error.message
  }
  return 'Could not upload the photo. Try again.'
}

function PhotoCard({ user }: { user: SessionUser }) {
  const { avatarUrl, reloadAvatar } = useSession()
  const input = useRef<HTMLInputElement>(null)
  // The picked file waits in the crop dialog until it is framed and saved.
  const [pending, setPending] = useState<File | null>(null)
  const [error, setError] = useState('')

  function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // Reset so choosing the same file again still triggers a change.
    event.target.value = ''
    if (!file) return
    // Any format the browser can decode works: the crop is re-encoded before upload.
    if (file.type && !file.type.startsWith('image/')) return setError('Choose an image file.')
    if (file.size > AVATAR_SOURCE_MAX_BYTES) return setError('Choose an image of 25 MB or less.')
    setError('')
    setPending(file)
  }

  async function upload(cropped: File) {
    try {
      await uploadAvatar(cropped)
    } catch (cause) {
      // Shown inside the crop dialog, which stays open so people can retry.
      throw new Error(avatarError(cause))
    }
    setPending(null)
    await reloadAvatar()
  }

  return (
    <SettingsCard title="Photo" hint="Shown in the sidebar and to your agents.">
      <div className="flex items-center gap-4">
        <UserAvatar name={user.display_name} src={avatarUrl} size={64} />
        <div className="space-y-1.5">
          <input ref={input} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-label="Profile photo file" onChange={onFile} />
          <Button type="button" variant="outline" size="sm" onClick={() => input.current?.click()}>
            <ImageUp />
            {avatarUrl ? 'Change photo' : 'Upload photo'}
          </Button>
          {error ? (
            <ErrorText className="text-2xs">
              {error}
            </ErrorText>
          ) : (
            <p className="text-2xs text-muted-foreground">Any image; you can crop it to a square before saving.</p>
          )}
        </div>
      </div>
      <AvatarCropDialog file={pending} onCancel={() => setPending(null)} onSave={upload} />
    </SettingsCard>
  )
}

/* ── Profile ────────────────────────────────────────────────────────────── */

type ProfileForm = { display_name: string; email: string; phone: string }
type ProfileErrors = Partial<Record<keyof ProfileForm, string>>

function validateProfile(form: ProfileForm): ProfileErrors {
  const errors: ProfileErrors = {}
  const name = form.display_name.trim()
  if (!name) errors.display_name = 'Enter a display name.'
  else if (name.length > 100) errors.display_name = 'Use 100 characters or fewer.'
  const email = form.email.trim()
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) errors.email = 'Enter a valid email address.'
  const phone = form.phone.trim()
  if (phone && !PHONE_PATTERN.test(phone)) errors.phone = 'Use digits and + - ( ) . only.'
  return errors
}

function ProfileCard({ user }: { user: SessionUser }) {
  const { updateUser } = useSession()
  // /auth/me does not return the phone yet, so it is only known after a save.
  const phoneKnown = user.phone !== undefined
  const initial: ProfileForm = { display_name: user.display_name, email: user.email, phone: user.phone ?? '' }
  const [form, setForm] = useState(initial)
  const [errors, setErrors] = useState<ProfileErrors>({})
  const save = useSave()

  // Pick up changes saved elsewhere (another card or a fresh session).
  useEffect(() => setForm({ display_name: user.display_name, email: user.email, phone: user.phone ?? '' }), [user.display_name, user.email, user.phone])

  const changed = (Object.keys(form) as (keyof ProfileForm)[]).filter(key => form[key].trim() !== initial[key].trim())

  const set = (key: keyof ProfileForm) => (event: ChangeEvent<HTMLInputElement>) => {
    setForm(current => ({ ...current, [key]: event.target.value }))
    setErrors(current => ({ ...current, [key]: undefined }))
  }

  function submit() {
    const found = validateProfile(form)
    setErrors(found)
    if (Object.keys(found).length > 0) return
    // Send only what changed; an emptied phone removes the number.
    const patch = Object.fromEntries(changed.map(key => [key, key === 'phone' ? form.phone.trim() || null : form[key].trim()]))
    save
      .run(async () => {
        const profile = await updateProfile(patch)
        updateUser(profile)
      })
      .catch((cause: unknown) => {
        if (!(cause instanceof ApiError)) return
        if (cause.status === 409) {
          save.setError('')
          setErrors({ email: 'Another account already uses this email address.' })
        } else if (Object.keys(cause.fields).length > 0) {
          setErrors(cause.fields as ProfileErrors)
        }
      })
  }

  return (
    <SettingsCard title="Profile" hint="The administrator account for this instance." onSubmit={submit} dirty={changed.length > 0} status={save.status} error={save.error}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Display name" htmlFor="profile-name" error={errors.display_name}>
          <Input {...invalidProps('profile-name', errors.display_name)} autoComplete="name" maxLength={100} value={form.display_name} onChange={set('display_name')} className="h-9 text-xs md:text-xs" />
        </Field>
        <Field label="Email" htmlFor="profile-email" hint="You sign in with this address." error={errors.email}>
          <Input {...invalidProps('profile-email', errors.email)} type="email" autoComplete="email" maxLength={254} value={form.email} onChange={set('email')} className="h-9 text-xs md:text-xs" />
        </Field>
        <Field
          label="Phone (optional)"
          htmlFor="profile-phone"
          hint={phoneKnown ? 'Leave empty to remove it.' : 'Your saved number is not shown here yet. Enter one to replace it.'}
          error={errors.phone}
        >
          <Input {...invalidProps('profile-phone', errors.phone)} type="tel" autoComplete="tel" maxLength={32} value={form.phone} onChange={set('phone')} placeholder="+52 55 1234 5678" className="h-9 text-xs md:text-xs" />
        </Field>
      </div>
    </SettingsCard>
  )
}

/* ── Language & region ──────────────────────────────────────────────────── */

function RegionCard({ prefs }: { prefs: PreferencesState }) {
  const { preferences, error: loadError, reload } = prefs
  const [language, setLanguage] = useState('en')
  const [timezone, setTimezone] = useState('UTC')
  const save = useSave()
  const device = deviceTimeZone()

  useEffect(() => {
    if (!preferences) return
    setLanguage(preferences.language)
    setTimezone(preferences.timezone)
  }, [preferences])

  if (!preferences) {
    return (
      <SettingsCard title="Language & region">
        {loadError ? (
          <div className="flex items-center justify-between gap-3 text-xs">
            <span role="alert" className="text-danger">
              {loadError}
            </span>
            <Button type="button" variant="outline" size="sm" onClick={reload}>
              <RotateCw />
              Try again
            </Button>
          </div>
        ) : (
          <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner />
            Loading preferences…
          </p>
        )}
      </SettingsCard>
    )
  }

  const dirty = language !== preferences.language || timezone !== preferences.timezone

  function submit() {
    const patch = {
      ...(language !== preferences!.language ? { language } : {}),
      ...(timezone !== preferences!.timezone ? { timezone } : {}),
    }
    save.run(() => prefs.save(patch)).catch((cause: unknown) => {
      if (cause instanceof ApiError && Object.keys(cause.fields).length > 0) save.setError(Object.values(cause.fields)[0])
    })
  }

  return (
    <SettingsCard title="Language & region" hint="Saved to your account and used across devices." onSubmit={submit} dirty={dirty} status={save.status} error={save.error}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Language" htmlFor="profile-language" hint="The interface is in English for now.">
          <SimpleSelect id="profile-language" label="Language" value={language} onChange={setLanguage} options={languageOptions(language)} />
        </Field>
        <Field
          label="Time zone"
          htmlFor="profile-timezone"
          hint={
            timezone === device ? (
              'Schedules and quiet hours use this time zone.'
            ) : (
              <button type="button" className="text-violet-soft underline-offset-2 hover:underline" onClick={() => setTimezone(device)}>
                Use this device's time zone ({device.replace(/_/g, ' ')})
              </button>
            )
          }
        >
          <SimpleSelect id="profile-timezone" label="Time zone" value={timezone} onChange={setTimezone} options={timeZoneOptions(timezone)} />
        </Field>
      </div>
    </SettingsCard>
  )
}

export function AccountSection({ user, prefs }: { user: SessionUser; prefs: PreferencesState }) {
  return (
    <SettingsGroups>
      <PhotoCard user={user} />
      <ProfileCard user={user} />
      <RegionCard prefs={prefs} />
    </SettingsGroups>
  )
}
