import { useEffect, useMemo, useState } from 'react'
import { Loader2 } from 'lucide-react'

import { getUsage, getUsageRuns, type RunUsage, type UsageSummary } from '@/lib/api'
import { BILLING_LABELS, costLabel, formatCost, formatTokens } from '@/lib/usage'
import { cn } from '@/lib/utils'
import { SectionTitle } from './controls'

const PERIODS = [7, 30, 90] as const

/** Tokens and estimated cost per agent, per model and per run, over a chosen period. */
export function UsageSection() {
  const [days, setDays] = useState<number>(30)
  const [summary, setSummary] = useState<UsageSummary | null>(null)
  const [runs, setRuns] = useState<RunUsage[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setError(null)
    getUsage(days, controller.signal)
      .then(setSummary)
      .catch(err => !controller.signal.aborted && setError(err instanceof Error ? err.message : 'Could not load usage'))
    return () => controller.abort()
  }, [days])

  useEffect(() => {
    const controller = new AbortController()
    getUsageRuns(10, controller.signal)
      .then(setRuns)
      .catch(() => !controller.signal.aborted && setRuns([]))
    return () => controller.abort()
  }, [])

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <SectionTitle title="Usage" hint="Tokens and estimated cost of your agents' model calls. Costs use list prices; your provider's bill is the final word." />
        <div role="radiogroup" aria-label="Period" className="flex shrink-0 rounded-lg border border-[var(--phoson-hairline)] p-0.5">
          {PERIODS.map(value => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={days === value}
              onClick={() => setDays(value)}
              className={cn(
                'rounded-md px-2.5 py-1 text-[0.7rem] tabular-nums transition-colors',
                days === value ? 'bg-[var(--phoson-surface-2)] text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {value} days
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-xs text-danger">{error}</p>}
      {!summary && !error && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-3.5 animate-spin" /> Loading usage…
        </p>
      )}
      {summary && <Summary summary={summary} />}
      <RecentRuns runs={runs} />
    </div>
  )
}

function Summary({ summary }: { summary: UsageSummary }) {
  const { totals } = summary
  if (totals.calls === 0) {
    return <p className="rounded-lg border border-dashed border-[var(--phoson-hairline)] px-3 py-6 text-center text-xs text-muted-foreground">No model calls in the last {summary.days} days.</p>
  }
  const maxAgent = Math.max(...summary.agents.map(item => item.tokens), 1)
  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <Stat label="Estimated cost" value={costLabel(totals)} hint={totals.unpriced_calls > 0 ? `${totals.unpriced_calls} calls without a known price` : undefined} />
        <Stat label="Tokens" value={formatTokens(totals.tokens)} hint={`${formatTokens(totals.input_tokens + totals.cache_read_tokens + totals.cache_write_tokens)} in · ${formatTokens(totals.output_tokens)} out`} />
        <Stat label="Runs" value={String(summary.runs)} hint={`${totals.calls} model calls`} />
      </div>

      <DailyChart summary={summary} />

      <section aria-labelledby="usage-agents" className="space-y-2">
        <h3 id="usage-agents" className="text-xs font-medium">By agent</h3>
        <ul className="space-y-2">
          {summary.agents.map(item => (
            <li key={item.agent_id ?? 'deleted'} className="space-y-1">
              <div className="flex items-baseline gap-2 text-xs">
                <span className="min-w-0 flex-1 truncate">{item.name ?? <span className="text-muted-foreground">Deleted agent</span>}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">{item.runs} {item.runs === 1 ? 'run' : 'runs'}</span>
                <span className="w-14 shrink-0 text-right tabular-nums text-muted-foreground">{formatTokens(item.tokens)}</span>
                <span className="w-20 shrink-0 text-right font-medium tabular-nums">{costLabel(item)}</span>
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-[var(--phoson-surface-2)]">
                <div className="h-full rounded-full bg-violet" style={{ width: `${(item.tokens / maxAgent) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="usage-models" className="space-y-2">
        <h3 id="usage-models" className="text-xs font-medium">By model</h3>
        <table className="w-full text-xs">
          <thead className="text-[0.68rem] text-muted-foreground">
            <tr className="text-left">
              <th className="pb-1 font-normal">Model</th>
              <th className="pb-1 font-normal">Billing</th>
              <th className="pb-1 text-right font-normal">Calls</th>
              <th className="pb-1 text-right font-normal">Tokens</th>
              <th className="pb-1 text-right font-normal">Cost</th>
            </tr>
          </thead>
          <tbody>
            {summary.models.map(item => (
              <tr key={`${item.provider}/${item.model}`} className="border-t border-[var(--phoson-hairline)]">
                <td className="max-w-0 truncate py-1.5 pr-2" title={`${item.provider} · ${item.model}`}>{item.model.split('/').pop()}</td>
                <td className="py-1.5 pr-2 text-muted-foreground">{BILLING_LABELS[item.billing] ?? item.billing}</td>
                <td className="py-1.5 text-right tabular-nums">{item.calls}</td>
                <td className="py-1.5 text-right tabular-nums">{formatTokens(item.tokens)}</td>
                <td className="py-1.5 text-right tabular-nums">{costLabel(item, item.billing)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  )
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-[var(--phoson-hairline)] px-3 py-2.5">
      <p className="text-[0.68rem] text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-lg font-medium tabular-nums">{value}</p>
      {hint && <p className="truncate text-[0.65rem] text-muted-foreground" title={hint}>{hint}</p>}
    </div>
  )
}

/** Days of the period as YYYY-MM-DD in the summary's timezone, oldest first. */
function periodDays(summary: UsageSummary): string[] {
  const format = new Intl.DateTimeFormat('en-CA', { timeZone: summary.timezone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const start = new Date(summary.since).getTime()
  return Array.from({ length: summary.days }, (_, i) => format.format(new Date(start + i * 86_400_000 + 43_200_000)))
}

const dayLabel = (day: string) => new Date(`${day}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' })

/** One bar per day: cost when anything was priced, tokens otherwise. */
function DailyChart({ summary }: { summary: UsageSummary }) {
  const byCost = summary.totals.cost_usd > 0
  const points = useMemo(() => {
    const values = new Map(summary.daily.map(item => [item.date, item]))
    return periodDays(summary).map(day => ({ day, tokens: values.get(day)?.tokens ?? 0, cost: values.get(day)?.cost_usd ?? 0 }))
  }, [summary])
  const value = (point: (typeof points)[number]) => (byCost ? point.cost : point.tokens)
  const max = Math.max(...points.map(value), 0)
  const format = (n: number) => (byCost ? formatCost(n) : formatTokens(n))
  const [active, setActive] = useState<number | null>(null)
  const shown = active === null ? null : points[active]

  return (
    <section aria-labelledby="usage-daily" className="space-y-2">
      <div className="flex items-baseline justify-between gap-2">
        <h3 id="usage-daily" className="text-xs font-medium">{byCost ? 'Estimated cost per day' : 'Tokens per day'}</h3>
        <span className="text-[0.68rem] tabular-nums text-muted-foreground" aria-live="polite">
          {shown ? `${dayLabel(shown.day)} · ${formatCost(shown.cost)} · ${formatTokens(shown.tokens)} tokens` : `Peak ${format(max)}`}
        </span>
      </div>
      <div className="relative">
        <div className="absolute inset-x-0 top-0 border-t border-dashed border-[var(--phoson-hairline)]" aria-hidden />
        <div className="flex h-28 items-end gap-[2px] border-b border-[var(--phoson-hairline)]" aria-hidden onMouseLeave={() => setActive(null)}>
          {points.map((point, i) => {
            const height = max > 0 ? (value(point) / max) * 100 : 0
            return (
              <div key={point.day} className="flex h-full min-w-0 flex-1 items-end" onMouseEnter={() => setActive(i)}>
                <div
                  className={cn('w-full rounded-t-[4px] transition-opacity', active !== null && active !== i ? 'bg-violet/45' : 'bg-violet')}
                  style={{ height: value(point) > 0 ? `max(${height}%, 2px)` : 0 }}
                />
              </div>
            )
          })}
        </div>
        <div className="mt-1 flex justify-between text-[0.65rem] text-muted-foreground" aria-hidden>
          <span>{dayLabel(points[0].day)}</span>
          <span>{dayLabel(points[points.length - 1].day)}</span>
        </div>
      </div>
      <table className="sr-only">
        <caption>Usage per day</caption>
        <thead>
          <tr>
            <th>Day</th>
            <th>Tokens</th>
            <th>Estimated cost</th>
          </tr>
        </thead>
        <tbody>
          {points.filter(point => point.tokens > 0).map(point => (
            <tr key={point.day}>
              <td>{point.day}</td>
              <td>{point.tokens}</td>
              <td>{formatCost(point.cost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

const when = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function RecentRuns({ runs }: { runs: RunUsage[] | null }) {
  if (!runs || runs.length === 0) return null
  return (
    <section aria-labelledby="usage-runs" className="space-y-2">
      <h3 id="usage-runs" className="text-xs font-medium">Recent runs</h3>
      <ul className="divide-y divide-[var(--phoson-hairline)]">
        {runs.map(run => (
          <li key={run.worker_task_id} className="flex items-center gap-3 py-2 text-xs">
            <div className="min-w-0 flex-1">
              <p className="truncate">{run.task_title ?? run.title ?? 'Deleted conversation'}</p>
              <p className="truncate text-[0.68rem] text-muted-foreground">
                {[run.agent_name ?? 'Deleted agent', run.model.split('/').pop(), when(run.started_at)].join(' · ')}
              </p>
            </div>
            <span className="shrink-0 tabular-nums text-muted-foreground">{formatTokens(run.tokens)}</span>
            <span className="w-20 shrink-0 text-right font-medium tabular-nums">{costLabel(run, run.billing)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
