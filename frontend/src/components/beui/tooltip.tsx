// Stands in for beui's motion tooltip (and its positioning stack): the buttons
// that use it already carry an aria-label, and a native title shows the hint.

import { cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react'

export function Tooltip({ content, children }: { content: ReactNode; side?: string; children: ReactElement }) {
  if (!isValidElement<{ title?: string }>(children) || typeof content !== 'string') return children
  return cloneElement(children, { title: content })
}
