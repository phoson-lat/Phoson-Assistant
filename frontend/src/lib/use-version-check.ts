import { useEffect, useState, useCallback } from 'react'
import { getVersion, forceVersionCheck, type VersionInfo } from './api'

// Global state to share across components
let globalVersionInfo: VersionInfo | null = null
let globalListeners: Set<() => void> = new Set()
let checkInterval: ReturnType<typeof setInterval> | null = null

function notifyListeners() {
  globalListeners.forEach(listener => listener())
}

function setGlobalVersionInfo(info: VersionInfo) {
  globalVersionInfo = info
  notifyListeners()
}

export function useVersionCheck(options?: {
  /** Check interval in milliseconds. Default: 5 minutes. */
  intervalMs?: number
  /** Check immediately on mount. Default: true */
  immediate?: boolean
}) {
  const [versionInfo, setVersionInfo] = useState<VersionInfo | null>(globalVersionInfo)
  const [isChecking, setIsChecking] = useState(false)

  const check = useCallback(async (force = false) => {
    setIsChecking(true)
    try {
      const info = force ? await forceVersionCheck() : await getVersion()
      setGlobalVersionInfo(info)
      setVersionInfo(info)
    } catch (error) {
      console.warn('Version check failed:', error)
    } finally {
      setIsChecking(false)
    }
  }, [])

  useEffect(() => {
    // Subscribe to global updates
    const listener = () => {
      setVersionInfo(globalVersionInfo)
    }
    globalListeners.add(listener)
    return () => {
      globalListeners.delete(listener)
    }
  }, [])

  useEffect(() => {
    if (options?.immediate !== false) {
      check()
    }

    const interval = options?.intervalMs ?? 5 * 60 * 1000 // 5 minutes default
    if (interval > 0) {
      checkInterval = setInterval(() => check(), interval)
    }
    return () => {
      if (checkInterval) clearInterval(checkInterval)
    }
  }, [check, options?.intervalMs, options?.immediate])

  return {
    versionInfo,
    isChecking,
    check: () => check(true), // force check
  }
}

// Helper to manually trigger a check from anywhere (e.g., button click)
export function triggerVersionCheck() {
  if (checkInterval) {
    // If there's an active interval, just force one check
    forceVersionCheck().then(setGlobalVersionInfo).catch(console.warn)
  } else {
    // No active hook, do a one-off check
    forceVersionCheck().then(setGlobalVersionInfo).catch(console.warn)
  }
}

// Get current cached version without subscribing
export function getCachedVersionInfo(): VersionInfo | null {
  return globalVersionInfo
}