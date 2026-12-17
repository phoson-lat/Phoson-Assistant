import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2 } from 'lucide-react'

import type { Attachment } from '@/lib/api'
import { cn } from '@/lib/utils'
import { extensionOf } from './file-kind'
import { MAX_ROWS, columnName, parseDelimited, readWorkbook, type Sheet } from './sheet-data'

/*
 * A read-only spreadsheet grid for CSV, TSV and XLSX files: column letters and row
 * numbers like a spreadsheet, the first row frozen as the header, and only the rows in
 * view rendered, so files with many thousands of rows scroll smoothly.
 */

const ROW_HEIGHT = 26
const OVERSCAN = 12
const NUMBER_WIDTH = 56
const SAMPLE_ROWS = 200

/** Column widths from the longest text in a sample of rows. */
function columnWidths(rows: string[][]) {
  const columns = rows.reduce((most, row) => Math.max(most, row.length), 0)
  const widths: number[] = []
  for (let c = 0; c < columns; c++) {
    let longest = 0
    for (let r = 0; r < Math.min(rows.length, SAMPLE_ROWS); r++) longest = Math.max(longest, (rows[r][c] ?? '').length)
    widths.push(Math.min(320, Math.max(72, longest * 7.5 + 20)))
  }
  return widths
}

function useSheets(file: Attachment, blob: Blob) {
  const [state, setState] = useState<{ sheets: Sheet[] } | { error: string } | null>(null)
  useEffect(() => {
    let alive = true
    setState(null)
    const extension = extensionOf(file.filename)
    const load = extension === 'xlsx'
      ? readWorkbook(blob)
      : blob.text().then(text => {
          const { rows, truncated } = parseDelimited(text, extension === 'tsv' ? '\t' : undefined)
          return [{ name: file.filename, rows, truncated }]
        })
    load
      .then(sheets => alive && setState({ sheets }))
      .catch(error => alive && setState({ error: error instanceof Error ? error.message : 'Could not read this file.' }))
    return () => {
      alive = false
    }
  }, [file.filename, blob])
  return state
}

function Grid({ sheet }: { sheet: Sheet }) {
  const scroller = useRef<HTMLDivElement>(null)
  const [view, setView] = useState({ top: 0, height: 600 })
  const [selected, setSelected] = useState<{ row: number; column: number } | null>(null)
  const widths = useMemo(() => columnWidths(sheet.rows), [sheet.rows])
  const lefts = useMemo(() => {
    let left = NUMBER_WIDTH
    return widths.map(width => {
      const at = left
      left += width
      return at
    })
  }, [widths])
  const totalWidth = NUMBER_WIDTH + widths.reduce((sum, width) => sum + width, 0)
  const [header, ...body] = sheet.rows

  useEffect(() => {
    const element = scroller.current
    if (!element) return
    const measure = () => setView({ top: element.scrollTop, height: element.clientHeight || 600 })
    measure()
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null
    observer?.observe(element)
    return () => observer?.disconnect()
  }, [])

  const first = Math.max(0, Math.floor(view.top / ROW_HEIGHT) - OVERSCAN)
  const last = Math.min(body.length, Math.ceil((view.top + view.height) / ROW_HEIGHT) + OVERSCAN)
  const selectedText = selected ? (sheet.rows[selected.row]?.[selected.column] ?? '') : ''

  const cell = (text: string, rowIndex: number, column: number, sticky = false) => (
    <div
      key={column}
      role="gridcell"
      title={text.length > 40 ? text : undefined}
      onClick={() => setSelected({ row: rowIndex, column })}
      className={cn(
        'absolute top-0 h-full truncate border-r border-b border-[var(--dashboard-border)] px-2 leading-[26px]',
        /^-?[\d.,]+%?$/.test(text) && 'text-right tabular-nums',
        sticky && 'font-semibold text-foreground',
        selected?.row === rowIndex && selected.column === column && 'z-[1] outline-2 -outline-offset-2 outline-violet',
      )}
      style={{ left: lefts[column], width: widths[column] }}
    >
      {text}
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-[var(--dashboard-border)] px-3 font-mono text-xs">
        <span className="w-14 shrink-0 text-muted-foreground">{selected ? `${columnName(selected.column)}${selected.row + 1}` : ''}</span>
        <span className="min-w-0 truncate" title={selectedText}>{selectedText}</span>
      </div>
      <div
        ref={scroller}
        role="grid"
        aria-label={sheet.name}
        aria-rowcount={sheet.rows.length}
        onScroll={event => setView({ top: event.currentTarget.scrollTop, height: event.currentTarget.clientHeight || 600 })}
        className="relative min-h-0 flex-1 overflow-auto text-xs"
      >
        <div style={{ width: totalWidth, height: (body.length + 2) * ROW_HEIGHT }} className="relative">
          {/* Column letters and the header row stay in view while the rows scroll. */}
          <div className="sticky top-0 z-[2] bg-[var(--phoson-surface-2)]" style={{ width: totalWidth }}>
            <div role="row" className="relative text-muted-foreground" style={{ height: ROW_HEIGHT }}>
              <div className="sticky left-0 z-[1] h-full border-r border-b border-[var(--dashboard-border)] bg-[var(--phoson-surface-2)]" style={{ width: NUMBER_WIDTH }} />
              {widths.map((width, column) => (
                <div key={column} role="columnheader" className="absolute top-0 h-full border-r border-b border-[var(--dashboard-border)] text-center leading-[26px]" style={{ left: lefts[column], width }}>
                  {columnName(column)}
                </div>
              ))}
            </div>
            {header && (
              <div role="row" className="relative bg-background" style={{ height: ROW_HEIGHT }}>
                <div className="sticky left-0 z-[1] h-full border-r border-b border-[var(--dashboard-border)] bg-[var(--phoson-surface-2)] text-center leading-[26px] text-muted-foreground" style={{ width: NUMBER_WIDTH }}>1</div>
                {header.map((text, column) => cell(text, 0, column, true))}
              </div>
            )}
          </div>
          {body.slice(first, last).map((row, offset) => {
            const index = first + offset
            return (
              <div key={index} role="row" className="absolute left-0 hover:bg-muted/40" style={{ top: (index + 2) * ROW_HEIGHT, height: ROW_HEIGHT, width: totalWidth }}>
                <div className="sticky left-0 z-[1] h-full border-r border-b border-[var(--dashboard-border)] bg-[var(--phoson-surface-2)] text-center leading-[26px] text-muted-foreground" style={{ width: NUMBER_WIDTH }}>
                  {index + 2}
                </div>
                {row.map((text, column) => cell(text, index + 1, column))}
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

export function SpreadsheetView({ file, blob }: { file: Attachment; blob: Blob }) {
  const state = useSheets(file, blob)
  const [active, setActive] = useState(0)
  if (state === null) {
    return (
      <div role="status" className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Reading the spreadsheet…
      </div>
    )
  }
  if ('error' in state) return <p role="alert" className="p-6 text-sm text-danger">{state.error}</p>
  const sheet = state.sheets[Math.min(active, state.sheets.length - 1)]
  if (!sheet || sheet.rows.length === 0) return <p className="p-6 text-sm text-muted-foreground">This file has no rows.</p>
  const columns = sheet.rows.reduce((most, row) => Math.max(most, row.length), 0)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        <Grid key={sheet.name} sheet={sheet} />
      </div>
      <div className="flex h-8 shrink-0 items-center gap-1 overflow-x-auto border-t border-[var(--dashboard-border)] px-2 text-xs">
        {state.sheets.length > 1 &&
          state.sheets.map((item, index) => (
            <button
              key={item.name}
              type="button"
              onClick={() => setActive(index)}
              aria-pressed={item === sheet}
              className={cn('shrink-0 rounded px-2 py-0.5', item === sheet ? 'bg-violet/15 text-foreground' : 'text-muted-foreground hover:text-foreground')}
            >
              {item.name}
            </button>
          ))}
        <span className="ml-auto shrink-0 text-muted-foreground">
          {sheet.rows.length.toLocaleString()} rows · {columns} columns
          {sheet.truncated && ` · first ${MAX_ROWS.toLocaleString()} shown`}
        </span>
      </div>
    </div>
  )
}
