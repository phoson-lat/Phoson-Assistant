import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import type { MessageUsage } from '@/lib/api'
import { BILLING_LABELS, costLabel, formatCost, formatTokens } from '@/lib/usage'

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="truncate font-mono tabular-nums text-foreground/85">{value}</span>
    </div>
  )
}

/** What the run behind a reply used: tokens and estimated cost, with the detail a click away. */
export function UsageChip({ usage }: { usage: MessageUsage }) {
  const cost = costLabel(usage, usage.billing)
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="rounded-md px-1 text-[0.65rem] tabular-nums text-muted-foreground transition-colors dashboard-hover hover:text-foreground"
          aria-label={`Usage: ${formatTokens(usage.tokens)} tokens, ${cost}`}
        >
          {formatTokens(usage.tokens)} tokens · {cost}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3">
        <div className="space-y-1.5 text-xs">
          <p className="pb-1 font-medium">Usage of this reply</p>
          <Row label="Input" value={formatTokens(usage.input_tokens)} />
          <Row label="Output" value={formatTokens(usage.output_tokens)} />
          {usage.cache_read_tokens > 0 && <Row label="Cache read" value={formatTokens(usage.cache_read_tokens)} />}
          {usage.cache_write_tokens > 0 && <Row label="Cache write" value={formatTokens(usage.cache_write_tokens)} />}
          <Row label="Model calls" value={String(usage.calls)} />
          <div className="my-1.5 border-t border-[var(--phoson-hairline)]" />
          <Row label="Model" value={usage.model.split('/').pop() || '—'} />
          <Row label="Billing" value={BILLING_LABELS[usage.billing] ?? usage.billing} />
          <Row label="Estimated cost" value={usage.billing === 'api' ? cost : formatCost(0)} />
          {usage.billing === 'api' && usage.unpriced_calls > 0 && (
            <p className="pt-1 text-[0.68rem] text-muted-foreground">This model has no known price, so part of the cost is not counted.</p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
