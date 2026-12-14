import { Plug } from 'lucide-react'
import { useTheme } from 'next-themes'
import { useEffect, useState, type ComponentType } from 'react'

import { cn } from '@/lib/utils'

import { BRAND_LOGO } from './brand-logos'

interface BrandLogoProps {
  /** Brand id from `brand-logos.ts` (e.g. "telegram", "github"). */
  id: string
  /** Size in px (the SVGs are 1em). */
  size?: number
  className?: string
  /** Icon to show when there is no brand logo, so rows never misalign. */
  fallback?: ComponentType<{ className?: string; style?: React.CSSProperties }>
}

/**
 * Official full-color brand logo (svgl.app), ported from Phoson-Desktop.
 * Brands with a dark-theme variant switch with `next-themes`.
 */
export function BrandLogo({ id, size = 16, className, fallback: Fallback = Plug }: BrandLogoProps) {
  const { resolvedTheme } = useTheme()
  // Until mounted the real theme is unknown, so the light variant is used.
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const variants = BRAND_LOGO[id]
  if (!variants) {
    return <Fallback aria-hidden className={cn('shrink-0 text-muted-foreground', className)} style={{ width: size, height: size }} />
  }

  const svg = mounted && resolvedTheme === 'dark' && variants.dark ? variants.dark : variants.light
  return (
    <span
      aria-hidden
      className={cn('inline-flex shrink-0 items-center justify-center', className)}
      style={{ fontSize: size, lineHeight: 1 }}
      // Generated from vetted SVG files by scripts/gen-brand-logos.mjs.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
