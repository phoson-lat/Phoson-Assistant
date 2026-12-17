import { describe, expect, it } from 'vitest'

import { columnName, detectDelimiter, parseDelimited } from './sheet-data'

describe('delimited text', () => {
  it('parses quoted fields with delimiters, line breaks and quotes', () => {
    const text = '﻿name,notes\r\n"Horn, Shepard","said ""hi""\nthen left"\r\nAna,\n'
    expect(parseDelimited(text).rows).toEqual([['name', 'notes'], ['Horn, Shepard', 'said "hi"\nthen left'], ['Ana', '']])
  })

  it('finds the delimiter from the first line', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';')
    expect(detectDelimiter('a\tb\n1\t2')).toBe('\t')
    expect(detectDelimiter('single')).toBe(',')
  })

  it('names columns like a spreadsheet', () => {
    expect([0, 25, 26, 51, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'ZZ', 'AAA'])
  })
})
