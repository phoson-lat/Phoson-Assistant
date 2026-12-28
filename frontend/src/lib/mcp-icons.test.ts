import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { forgetServerIcons, rememberServerIcons, useServerIcons } from './mcp-icons'

describe('server icons', () => {
  it('drops the icons of servers that are gone, and all of them on sign-out', () => {
    const { result, rerender } = renderHook(() => useServerIcons(false))
    rememberServerIcons([{ name: 'a', icon: 'data:a' }, { name: 'b', icon: 'data:b' }])
    rerender()
    rememberServerIcons([{ name: 'b', icon: 'data:b' }])
    rerender()
    expect(result.current).toEqual({ b: 'data:b' })
    forgetServerIcons()
    rerender()
    expect(result.current).toEqual({})
  })

  it('ignores an answer that arrives after a newer list', async () => {
    let answer = (_: Response) => {}
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => (answer = resolve))))
    forgetServerIcons()
    const { result, rerender } = renderHook(() => useServerIcons(true))
    rememberServerIcons([{ name: 'a', icon: 'data:new' }])
    answer(new Response(JSON.stringify([{ name: 'a', icon: 'data:old' }]), { headers: { 'Content-Type': 'application/json' } }))
    await new Promise(resolve => setTimeout(resolve))
    rerender()
    expect(result.current).toEqual({ a: 'data:new' })
    vi.unstubAllGlobals()
  })
})
