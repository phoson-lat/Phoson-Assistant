import { Route } from 'lucide-react'

import { cn } from '@/lib/utils'
import { PROVIDER_LOGO } from './provider-logos'

/**
 * Monochrome model-provider logo, same component as Phoson-Desktop.
 * The SVGs use currentColor, so they follow the text color in both themes.
 * Providers without a logo get a neutral glyph so lists stay aligned.
 */
export function ProviderLogo({ id, size = 18, className }: { id: string; size?: number; className?: string }) {
  // ChatGPT sign-in reuses its parent company's logo, as in Phoson-Desktop.
  const svg = PROVIDER_LOGO[id === 'chatgpt' ? 'openai' : id]
  if (!svg) return <Route aria-hidden className={cn('shrink-0 opacity-70', className)} style={{ width: size, height: size }} />
  return (
    <span
      aria-hidden
      className={cn('inline-flex shrink-0 items-center justify-center', className)}
      style={{ fontSize: size, lineHeight: 1 }}
      // Static, vetted SVG strings from provider-logos.ts; never user input.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
