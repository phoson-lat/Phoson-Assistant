import { useCallback, useEffect, useRef } from 'react'

/** How close to the end still counts as "at the bottom", in pixels. */
const THRESHOLD = 80

/**
 * Keeps a scrolling thread pinned to its end while it grows (streamed text, code
 * that finishes highlighting, diagrams that render late), but only while the
 * reader is already at the end: scrolling up to read leaves the position alone.
 * `stick()` jumps to the end on purpose, for example after sending a message.
 * Pass `attachKey` when the scroll or content element is replaced (another thread).
 */
export function useStickToBottom<T extends HTMLElement, C extends HTMLElement>(attachKey?: unknown) {
  const scrollRef = useRef<T>(null)
  const contentRef = useRef<C>(null)
  const pinned = useRef(true)

  const toEnd = useCallback(() => {
    const element = scrollRef.current
    element?.scrollTo?.({ top: element.scrollHeight })
  }, [])

  const stick = useCallback(() => {
    pinned.current = true
    toEnd()
  }, [toEnd])

  useEffect(() => {
    const element = scrollRef.current
    const content = contentRef.current
    if (!element || !content) return
    const onScroll = () => {
      pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight <= THRESHOLD
    }
    element.addEventListener('scroll', onScroll, { passive: true })
    // Growth from any source (late rendering included) follows the end while pinned.
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => pinned.current && toEnd()) : null
    observer?.observe(content)
    toEnd()
    return () => {
      element.removeEventListener('scroll', onScroll)
      observer?.disconnect()
    }
  }, [toEnd, attachKey])

  return { scrollRef, contentRef, stick }
}
