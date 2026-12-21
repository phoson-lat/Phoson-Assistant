import '@testing-library/jest-dom/vitest'
import { beforeEach } from 'vitest'

const storage = new Map<string, string>()
Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key), clear: () => storage.clear() } })
beforeEach(() => storage.clear())
import { cleanup, configure } from '@testing-library/react'
import { afterEach } from 'vitest'

afterEach(() => cleanup())

// Lazily loaded parts (the markdown renderer) can take over the default second on a busy machine.
configure({ asyncUtilTimeout: 4000 })

// jsdom lacks matchMedia; next-themes and the responsive layout need it.
Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
})

// jsdom lacks ResizeObserver; Radix measures some controls (Switch) with it.
if (!('ResizeObserver' in window)) {
  Object.defineProperty(window, 'ResizeObserver', {
    configurable: true,
    value: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  })
}

// jsdom lacks object URLs; image previews and avatar blobs use them.
if (typeof URL.createObjectURL !== 'function') {
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:test' })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
}

// jsdom lacks scrollIntoView; cmdk scrolls the highlighted option into view.
if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {}
