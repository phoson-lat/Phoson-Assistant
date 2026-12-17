import type { UsageTotals } from '@/lib/api'

/** 950 → "950", 12_400 → "12.4k", 3_200_000 → "3.2M". */
export function formatTokens(value: number): string {
  if (value >= 1_000_000) return `${trim(value / 1_000_000)}M`
  if (value >= 1000) return `${trim(value / 1000)}k`
  return String(value)
}

const trim = (value: number) => (value >= 100 ? value.toFixed(0) : value.toFixed(1).replace(/\.0$/, ''))

/** Small costs keep enough digits to be told apart: $0.0042, $0.0125, $0.12, $3.40. */
export function formatCost(value: number): string {
  if (value === 0) return '$0'
  if (value < 0.0001) return '<$0.0001'
  if (value < 1) return `$${value.toFixed(4).replace(/0{1,2}$/, '')}`
  return `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export const BILLING_LABELS: Record<string, string> = {
  api: 'Pay per token',
  subscription: 'Subscription',
  local: 'Local model',
}

/**
 * The cost to show for a set of calls. Subscription and local models cost nothing per call,
 * and a call to a model without a known price makes the total a lower bound.
 */
export function costLabel(usage: Pick<UsageTotals, 'cost_usd' | 'unpriced_calls'>, billing?: string): string {
  if (billing === 'subscription') return 'Subscription'
  if (billing === 'local') return 'Local'
  if (usage.unpriced_calls > 0) return usage.cost_usd > 0 ? `${formatCost(usage.cost_usd)}+` : 'Price unknown'
  return formatCost(usage.cost_usd)
}
