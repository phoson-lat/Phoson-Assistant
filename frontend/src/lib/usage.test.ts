import { describe, expect, it } from 'vitest'

import { costLabel, formatCost, formatTokens } from './usage'

describe('usage formatting', () => {
  it('shortens token counts', () => {
    expect(formatTokens(950)).toBe('950')
    expect(formatTokens(12_400)).toBe('12.4k')
    expect(formatTokens(2000)).toBe('2k')
    expect(formatTokens(3_200_000)).toBe('3.2M')
    expect(formatTokens(250_000)).toBe('250k')
  })

  it('keeps enough digits to tell small costs apart', () => {
    expect(formatCost(0)).toBe('$0')
    expect(formatCost(0.00001)).toBe('<$0.0001')
    expect(formatCost(0.0042)).toBe('$0.0042')
    expect(formatCost(0.125)).toBe('$0.125')
    expect(formatCost(0.12)).toBe('$0.12')
    expect(formatCost(0.0125)).toBe('$0.0125')
    expect(formatCost(0.5)).toBe('$0.50')
    expect(formatCost(1234.5)).toBe('$1,234.50')
  })

  it('says when a cost is a lower bound, unknown or not per token', () => {
    expect(costLabel({ cost_usd: 0.5, unpriced_calls: 0 })).toBe('$0.50')
    expect(costLabel({ cost_usd: 0.5, unpriced_calls: 2 })).toBe('$0.50+')
    expect(costLabel({ cost_usd: 0, unpriced_calls: 1 })).toBe('Price unknown')
    expect(costLabel({ cost_usd: 0, unpriced_calls: 0 }, 'subscription')).toBe('Subscription')
    expect(costLabel({ cost_usd: 0, unpriced_calls: 0 }, 'local')).toBe('Local')
  })
})
