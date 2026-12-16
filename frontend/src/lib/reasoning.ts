/*
 * Reasoning effort levels, after Phoson-Desktop's lib/reasoning.ts. They mirror the
 * engine's REASONING_EFFORTS; null is "auto": the model's own default.
 */

export const REASONING_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]

const LABELS: Record<ReasoningEffort, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Very high', max: 'Maximum' }

/** A level's label; an unknown one (a newer server) shows as its id. */
export const effortLabel = (value: string | null | undefined) =>
  !value ? 'Auto' : (LABELS[value as ReasoningEffort] ?? value)

/** Cold to hot: the color says how hard the model thinks, with the brand violet in the middle. */
const COLORS: Record<ReasoningEffort, string> = { low: '#38bdf8', medium: '#5b2eff', high: '#a855f7', xhigh: '#f59e0b', max: '#ef4444' }

export const EFFORT_AUTO_COLOR = '#8b8b93'

export const effortColor = (value: string | null | undefined) => (value ? (COLORS[value as ReasoningEffort] ?? EFFORT_AUTO_COLOR) : EFFORT_AUTO_COLOR)

/** 0…4, or -1 for auto. */
export const effortIndex = (value: string | null | undefined) => (value ? REASONING_EFFORTS.indexOf(value as ReasoningEffort) : -1)
