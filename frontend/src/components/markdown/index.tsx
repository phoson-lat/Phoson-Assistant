import { lazy, Suspense } from 'react'

import { cn } from '@/lib/utils'

/*
 * Entry point for rendered Markdown. The renderer (unified, sanitization, artifacts)
 * loads with the first agent reply, so screens without replies never download it.
 * Until it arrives the text shows as written, so nothing jumps or disappears.
 */

const MarkdownRenderer = lazy(() => import('./markdown-renderer').then(module => ({ default: module.MarkdownRenderer })))

export function Markdown({ content, streaming = false, className }: { content: string; streaming?: boolean; className?: string }) {
  return (
    <Suspense fallback={<div className={cn('prose-chat leading-relaxed whitespace-pre-wrap', className)}>{content}</div>}>
      <MarkdownRenderer content={content} streaming={streaming} className={className} />
    </Suspense>
  )
}
