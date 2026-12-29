import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// Without this, a size of our own reads as a colour and is dropped next to one.
const twMerge = extendTailwindMerge({ extend: { theme: { text: ['3xs', '2xs', 'compact'] } } })

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
