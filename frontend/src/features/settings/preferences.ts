import { useCallback, useEffect, useState } from 'react'

import { getPreferences, updatePreferences, type UserPreferences, type UserPreferencesPatch } from '@/lib/api'

/** Server times come back as HH:MM:SS; the inputs and the API both accept HH:MM. */
export const toMinutes = (value: string) => value.slice(0, 5)

/** Loads the user's preferences once and keeps them in sync with every save. */
export function usePreferences(enabled: boolean) {
  const [preferences, setPreferences] = useState<UserPreferences | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(() => {
    setError('')
    getPreferences()
      .then(setPreferences)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Could not load your preferences.'))
  }, [])

  useEffect(() => {
    if (enabled) load()
  }, [enabled, load])

  const save = useCallback(async (patch: UserPreferencesPatch) => {
    setPreferences(await updatePreferences(patch))
  }, [])

  return { preferences, error, reload: load, save }
}

export type PreferencesState = ReturnType<typeof usePreferences>

const LANGUAGES: Record<string, string> = { en: 'English', es: 'Español' }

export function languageOptions(current: string) {
  const options = Object.entries(LANGUAGES).map(([value, label]) => ({ value, label }))
  return current in LANGUAGES ? options : [...options, { value: current, label: current }]
}

let zoneCache: { value: string; label: string }[] | null = null

function offsetOf(zone: string) {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date()).find(item => item.type === 'timeZoneName')
    return part?.value ?? ''
  } catch {
    return ''
  }
}

/** Every IANA time zone the browser knows, labelled with its current UTC offset. */
export function timeZoneOptions(current: string) {
  if (!zoneCache) {
    // Typed in newer TypeScript libs only; available in all current browsers.
    const intl = Intl as typeof Intl & { supportedValuesOf?: (key: 'timeZone') => string[] }
    const zones = intl.supportedValuesOf?.('timeZone') ?? []
    // Browsers list canonical zones only, without UTC itself.
    zoneCache = ['UTC', ...zones.filter(zone => zone !== 'UTC')].map(zone => {
      const offset = offsetOf(zone)
      return { value: zone, label: `${zone.replace(/_/g, ' ')}${offset && zone !== 'UTC' ? ` (${offset})` : ''}` }
    })
  }
  return zoneCache.some(option => option.value === current) ? zoneCache : [{ value: current, label: current.replace(/_/g, ' ') }, ...zoneCache]
}

export const deviceTimeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}
