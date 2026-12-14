import { useVersionCheck } from '../lib/use-version-check'
import { AlertCircle, RefreshCw, ExternalLink, X } from 'lucide-react'
import { useState } from 'react'

/**
 * Non-intrusive banner that appears when a new version is available.
 * Place it near the top of your app layout (e.g., in App.tsx or a Layout component).
 */
export function UpdateBanner() {
  const { versionInfo, isChecking, check } = useVersionCheck()
  const [dismissed, setDismissed] = useState(false)
  const [checkingManually, setCheckingManually] = useState(false)

  if (!versionInfo?.update_available || dismissed) return null

  const handleDismiss = () => setDismissed(true)
  const handleCheckNow = async () => {
    setCheckingManually(true)
    await check()
    setCheckingManually(false)
  }

  return (
    <div
      className="fixed top-0 left-0 right-0 z-50 border-b border-amber-500/30 bg-amber-50 dark:bg-amber-950/30"
      role="status"
      aria-live="polite"
    >
      <div className="mx-auto max-w-7xl px-4 py-2 flex items-center justify-between gap-4 text-sm">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <AlertCircle className="size-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
          <span className="text-amber-800 dark:text-amber-200">
            Nueva versión <strong>{versionInfo.latest}</strong> disponible
            {versionInfo.current !== 'unknown' && (
              <> (actual: {versionInfo.current})</>
            )}
          </span>
          {versionInfo.notes && (
            <span className="text-amber-700 dark:text-amber-300 ml-2">— {versionInfo.notes}</span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {versionInfo.release_url && (
            <a
              href={versionInfo.release_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-200 bg-amber-100 dark:bg-amber-900/50 rounded-md hover:bg-amber-200 dark:hover:bg-amber-900 transition-colors"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              Ver release
            </a>
          )}
          <button
            onClick={handleCheckNow}
            disabled={isChecking || checkingManually}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-200 bg-amber-100 dark:bg-amber-900/50 rounded-md hover:bg-amber-200 dark:hover:bg-amber-900 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            aria-label="Comprobar actualizaciones ahora"
          >
            <RefreshCw
              className={`size-3.5 ${checkingManually || isChecking ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            Comprobar ahora
          </button>
          <button
            onClick={handleDismiss}
            className="p-1 text-amber-600 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-200 rounded-md hover:bg-amber-100 dark:hover:bg-amber-900/30 transition-colors"
            aria-label="Descartar esta notificación"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * Simple version indicator for settings/about pages.
 * Shows current version and update status.
 */
export function VersionIndicator() {
  const { versionInfo, isChecking, check } = useVersionCheck({ immediate: true, intervalMs: 0 })

  if (!versionInfo) return null

  return (
    <div className="flex items-center gap-2 text-sm text-muted-foreground">
      <span className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded">v{versionInfo.current}</span>
      {versionInfo.update_available && (
        <>
          <span className="text-xs text-amber-600 dark:text-amber-400">→ {versionInfo.latest}</span>
          <button
            onClick={check}
            disabled={isChecking}
            className="text-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            {isChecking ? 'Comprobando…' : 'Verificar'}
          </button>
        </>
      )}
    </div>
  )
}