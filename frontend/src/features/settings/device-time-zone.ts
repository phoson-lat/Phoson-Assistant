import { useEffect } from 'react'

import { getPreferences, updatePreferences } from '@/lib/api'
import { useSession } from '@/lib/session'
import { deviceTimeZone } from './preferences'

/**
 * Takes the device's time zone until someone chooses one: schedules, quiet hours and the
 * morning brief would otherwise run on UTC.
 */
export function useDeviceTimeZone() {
  const userId = useSession().user?.id
  useEffect(() => {
    const zone = deviceTimeZone()
    if (userId === undefined || zone === 'UTC') return
    getPreferences()
      .then(saved => (saved.timezone_confirmed === false && saved.timezone === 'UTC' ? updatePreferences({ timezone: zone }) : null))
      .catch(() => {}) // Tried again the next time the app opens.
  }, [userId])
}
