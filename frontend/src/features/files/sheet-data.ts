/* Tabular files as sheets of text cells: CSV and TSV parsed here, XLSX through read-excel-file. */

export type Sheet = { name: string; rows: string[][]; truncated: boolean }

// Past this many rows the viewer stops reading: download the file for the rest.
export const MAX_ROWS = 100_000
export const MAX_COLUMNS = 200

/** The delimiter of a CSV-like text, from its first line: tab, semicolon or comma. */
export function detectDelimiter(text: string): string {
  const firstLine = text.slice(0, text.indexOf('\n') === -1 ? undefined : text.indexOf('\n'))
  const count = (char: string) => firstLine.split(char).length - 1
  const [best] = ['\t', ';', ','].map(char => [char, count(char)] as const).sort((a, b) => b[1] - a[1])
  return best[1] > 0 ? best[0] : ','
}

/** RFC 4180 parsing: quoted fields may hold delimiters, line breaks and doubled quotes. */
export function parseDelimited(text: string, delimiter = detectDelimiter(text)): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0 // A UTF-8 byte order mark is not data.
  const endRow = () => {
    row.push(field)
    field = ''
    rows.push(row.length > MAX_COLUMNS ? row.slice(0, MAX_COLUMNS) : row)
    row = []
  }
  for (; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += char
    } else if (char === '"' && field === '') quoted = true
    else if (char === delimiter) {
      row.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i++
      endRow()
      if (rows.length >= MAX_ROWS) return { rows, truncated: i < text.length - 1 }
    } else field += char
  }
  if (field !== '' || row.length > 0) endRow()
  return { rows, truncated: false }
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) {
    // Dates without a time read as dates.
    const iso = value.toISOString()
    return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso.replace('T', ' ').replace(/\.000Z$/, '')
  }
  return String(value)
}

/** The sheets of an .xlsx workbook, read off the main thread by read-excel-file. */
export async function readWorkbook(blob: Blob): Promise<Sheet[]> {
  const { default: readExcelFile } = await import('read-excel-file/browser')
  const sheets = await readExcelFile(blob)
  return sheets.map(({ sheet, data }) => ({
    name: sheet,
    rows: data.slice(0, MAX_ROWS).map(row => row.slice(0, MAX_COLUMNS).map(cellText)),
    truncated: data.length > MAX_ROWS,
  }))
}

/** Spreadsheet column letters: 0 → A, 25 → Z, 26 → AA. */
export function columnName(index: number): string {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}
