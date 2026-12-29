import { Globe, Mail, Sparkles } from 'lucide-react'

import { BrandLogo } from '@/components/brand-logo'
import type { ChannelKind } from '@/lib/sample-data'
import { cn } from '@/lib/utils'

/** Channel mark: official app logo when there is one, a neutral glyph for Web and Email. */
export function ChannelIcon({ channel, size = 14, className }: { channel: ChannelKind | 'auto'; size?: number; className?: string }) {
  if (channel === 'web' || channel === 'email' || channel === 'auto') {
    const Icon = channel === 'web' ? Globe : channel === 'email' ? Mail : Sparkles
    return <Icon aria-hidden className={cn('shrink-0 text-muted-foreground', className)} style={{ width: size, height: size }} />
  }
  return <BrandLogo id={channel} size={size} className={className} />
}
