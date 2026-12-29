import type { ReactNode } from 'react'

import { Label } from '@/components/ui/label'

/** A labelled control with its hint, or its error. */
export function Field({ label, htmlFor, hint, error, children }: { label: string; htmlFor?: string; hint?: ReactNode; error?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-xs">
        {label}
      </Label>
      {children}
      {error ? (
        <p id={htmlFor ? `${htmlFor}-error` : undefined} className="text-2xs text-danger">
          {error}
        </p>
      ) : (
        hint && <p className="text-2xs text-muted-foreground">{hint}</p>
      )}
    </div>
  )
}
