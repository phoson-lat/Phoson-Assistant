import { useEffect, useState, type CSSProperties } from 'react'
import { Gauge } from 'lucide-react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useAgentModel } from '@/lib/agent-model'
import { REASONING_EFFORTS, effortColor, effortIndex, effortLabel, type ReasoningEffort } from '@/lib/reasoning'
import { cn } from '@/lib/utils'
import { ErrorText } from '@/components/ui/error-text'

/*
 * How hard the agent's model thinks, after Phoson-Desktop's ReasoningEffortPicker: bars
 * that light up like a volume control, a color per level (cold to hot) and particles
 * that speed up as it rises. It goes with the agent's default model, like the picker
 * beside it; models without the setting ignore it.
 */

/** The trigger's bars, lit up to the level in its color. */
function LevelBars({ index, color }: { index: number; color: string }) {
  return (
    <span className="flex items-end gap-[2px]" aria-hidden>
      {REASONING_EFFORTS.map((level, i) => {
        const on = i <= index
        return (
          <span
            key={level}
            className={cn('w-[3px] rounded-full transition-all duration-200', !on && 'bg-hairline')}
            style={{ height: 5 + i * 2, background: on ? color : undefined, boxShadow: on ? `0 0 ${3 + i * 2}px ${color}` : 'none' }}
          />
        )
      })}
    </span>
  )
}

/** A track filled to the level, crossed by particles faster and denser the higher it is. */
function SpeedParticles({ index, color }: { index: number; color: string }) {
  const level = Math.max(index, 0)
  const count = 5 + level * 2
  const duration = 2.4 - level * 0.42
  const fill = index < 0 ? 0 : ((index + 1) / REASONING_EFFORTS.length) * 100
  return (
    <div className="relative mt-3 h-9 overflow-hidden rounded-md bg-[var(--phoson-surface-2)]" aria-hidden>
      {fill > 0 && (
        <>
          <div className="absolute inset-y-0 left-0 transition-[width] duration-300 ease-out" style={{ width: `${fill}%`, background: `linear-gradient(90deg, ${color}12, ${color}3d)` }} />
          <div className="absolute inset-y-0 w-px transition-[left] duration-300 ease-out" style={{ left: `${fill}%`, background: color, boxShadow: `0 0 10px ${color}` }} />
        </>
      )}
      {Array.from({ length: count }, (_, i) => (
        <span
          key={i}
          className="phoson-particle absolute left-0 h-[2px] rounded-full"
          style={
            {
              width: 6 + level * 5,
              top: `${22 + (i % 3) * 26}%`,
              background: color,
              boxShadow: `0 0 ${3 + level * 3}px ${color}`,
              '--particle-travel': `${180 + level * 45}px`,
              animationDuration: `${duration.toFixed(2)}s`,
              animationDelay: `-${((i / count) * duration).toFixed(2)}s`,
            } as CSSProperties
          }
        />
      ))}
      <span className="pointer-events-none absolute inset-y-0 right-0 w-12 bg-gradient-to-l from-[var(--phoson-surface-2)] to-transparent" />
    </div>
  )
}

export function ReasoningEffortPicker() {
  const { model, chooseEffort } = useAgentModel()
  const saved = model?.reasoning_effort ?? null
  const [effort, setEffort] = useState<string | null>(saved)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => setEffort(saved), [saved])

  if (!model) return null
  const index = effortIndex(effort)
  const color = effortColor(effort)

  async function apply(value: ReasoningEffort | null) {
    setEffort(value)
    setError('')
    try {
      await chooseEffort(value)
    } catch {
      setEffort(saved)
      setError('Could not save the reasoning effort.')
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors dashboard-hover hover:text-foreground"
          aria-label={`Reasoning effort: ${effortLabel(effort)}`}
          title="Reasoning effort"
        >
          <Gauge className="size-3.5" style={{ color }} />
          <LevelBars index={index} color={color} />
          <span className="hidden tabular-nums sm:inline">{effortLabel(effort)}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" side="top" className="w-64 p-3">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Reasoning</span>
          <span style={{ color }}>{effortLabel(effort)}</span>
        </div>
        <SpeedParticles index={index} color={color} />
        <input
          type="range"
          className="mt-4 w-full"
          style={{ accentColor: color }}
          min={0}
          max={REASONING_EFFORTS.length - 1}
          step={1}
          value={Math.max(index, 0)}
          aria-label="Reasoning effort"
          aria-valuetext={effortLabel(effort)}
          onChange={event => void apply(REASONING_EFFORTS[Number(event.target.value)])}
        />
        <div className="mt-1 flex justify-between text-3xs text-muted-foreground">
          {REASONING_EFFORTS.map((level, i) => (
            <span key={level} className={cn(index >= 0 && i <= index && 'text-foreground/70')}>
              {level}
            </span>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void apply(null)}
          aria-pressed={index < 0}
          className={cn('mt-3 w-full rounded-md px-2 py-1.5 text-left text-2xs transition-colors dashboard-hover', index < 0 ? 'text-violet' : 'text-muted-foreground')}
        >
          Auto — leave it to the model
        </button>
        <p className="mt-2 text-2xs leading-snug text-muted-foreground">Applies to your agent's default model. Models without a reasoning setting ignore it.</p>
        {error && (
          <ErrorText className="mt-2 text-2xs">
            {error}
          </ErrorText>
        )}
      </PopoverContent>
    </Popover>
  )
}
