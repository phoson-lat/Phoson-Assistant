import { describe, expect, it } from 'vitest'

import { htmlDocument } from './html-document'

describe('HTML documents', () => {
  it('keep fragment links inside the frame', () => {
    expect(htmlDocument('<html><head lang="es"><title>x</title></head></html>')).toBe('<html><head lang="es"><base href="about:srcdoc"><title>x</title></head></html>')
    expect(htmlDocument('<p>bare</p>')).toBe('<base href="about:srcdoc"><p>bare</p>')
  })
})
