import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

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
})
