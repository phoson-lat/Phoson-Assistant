import { useEffect, useRef, useState } from 'react'

/**
 * Limits how often a fast-changing value reaches rendering: a throttle that
 * keeps the latest value (ported from Phoson-Desktop).
 *
 * Meant for streaming, where every new chunk would otherwise re-parse the whole
 * Markdown of the reply in progress. While `enabled`, the value refreshes at
 * most every `ms`; once disabled the exact value shows at once, so the final
 * text is never left behind.
 */
export function useThrottledValue<T>(value: T, enabled: boolean, ms = 140): T {
  const [shown, setShown] = useState(value)
  /** The latest value received (may be ahead of `shown`). */
  const latest = useRef(value)
  const scheduled = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  latest.current = value

  useEffect(() => {
    if (!enabled) {
      if (timer.current !== null) {
        clearTimeout(timer.current)
        timer.current = null
      }
      scheduled.current = false
      setShown(value)
      return
    }
    // A refresh is already pending.
    if (scheduled.current) return
    setShown(value)
    scheduled.current = true
    timer.current = setTimeout(() => {
      timer.current = null
      scheduled.current = false
      setShown(latest.current)
    }, ms)
  }, [value, enabled, ms])

  // No timers left behind on unmount.
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current)
    },
    [],
  )

  return enabled ? shown : value
}
