import { describe, expect, it } from 'vitest'

import { referencedPaths, localPath } from '@/lib/local-path'
import { fileKind, fileLanguage } from './file-kind'

describe('file kinds', () => {
  it('picks a viewer from the type and the name', () => {
    const kind = (filename: string, mime_type = 'application/octet-stream') => fileKind({ filename, mime_type })
    expect(kind('page.html', 'text/html')).toBe('html')
    expect(kind('notes.md')).toBe('markdown')
    expect(kind('chart.png', 'image/png')).toBe('image')
    expect(kind('logo.svg', 'image/svg+xml')).toBe('code')
    expect(kind('clip.mp4', 'video/mp4')).toBe('video')
    expect(kind('voice.ogg', 'audio/ogg')).toBe('audio')
    expect(kind('report.pdf', 'application/pdf')).toBe('pdf')
    expect(kind('main.py')).toBe('code')
    expect(kind('data.csv', 'text/csv')).toBe('sheet')
    expect(kind('book.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe('sheet')
    expect(kind('archive.zip', 'application/zip')).toBe('other')
    expect([fileLanguage('main.py'), fileLanguage('app.tsx'), fileLanguage('data.csv')]).toEqual(['python', 'tsx', 'text'])
  })
})

describe('local paths', () => {
  it('keeps sandbox paths and leaves web addresses alone', () => {
    expect(localPath('./viz/chart.png')).toBe('viz/chart.png')
    expect(localPath('/home/phos/out/a%20b.csv')).toBe('out/a b.csv')
    expect(localPath('out/a%23b%3F.csv')).toBe('out/a#b?.csv')
    expect(localPath('out/%2E%2E%2Fsecret')).toBeNull()
    for (const target of ['https://x.com/a.png', '//cdn/x.js', '#top', 'mailto:a@b.c', '/etc/passwd', '../secret']) {
      expect(localPath(target)).toBeNull()
    }
    expect([...referencedPaths('![a](plot.png) and [b](~/out/b.csv "t") [c](https://x.y)')]).toEqual(['plot.png', 'out/b.csv'])
  })
})
