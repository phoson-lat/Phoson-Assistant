import { useEffect } from 'react'

import { updatePreferences } from '@/lib/api'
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
    // The server keeps a zone someone chose.
    updatePreferences({ device_timezone: zone })
      .catch(() => {}) // Tried again the next time the app opens.
  }, [userId])
}
