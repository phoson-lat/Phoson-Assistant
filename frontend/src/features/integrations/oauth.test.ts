import { describe, expect, it } from 'vitest'

import { readReturn, returnAddress } from './oauth'

describe('returnAddress', () => {
  it('comes straight back over HTTPS with a domain, or on this computer', () => {
    expect(returnAddress({ protocol: 'https:', hostname: 'phoson.example.com', origin: 'https://phoson.example.com' })).toEqual({ uri: 'https://phoson.example.com/integrations/oauth/callback', paste: false })
    expect(returnAddress({ protocol: 'http:', hostname: 'localhost', origin: 'http://localhost:5173' }).paste).toBe(false)
  })

  it('asks to paste the address when the server has only a private address', () => {
    for (const location of [{ protocol: 'http:', hostname: '192.168.1.10', origin: 'http://192.168.1.10' }, { protocol: 'https:', hostname: '10.0.0.2', origin: 'https://10.0.0.2' }]) {
      expect(returnAddress(location)).toEqual({ uri: 'http://localhost/integrations/oauth/callback', paste: true })
    }
  })
})

describe('readReturn', () => {
  it('takes the code and state from the pasted address', () => {
    expect(readReturn(' http://localhost/integrations/oauth/callback?code=c&state=s ')).toEqual({ code: 'c', state: 's' })
    expect(readReturn('http://localhost/x?error=access_denied&state=s')).toEqual({ error: 'The sign-in was not approved (access_denied).' })
    expect(readReturn('c')).toHaveProperty('error')
  })
})
