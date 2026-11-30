import { useEffect, useState } from 'react'
import { Check, ChevronDown, CircleAlert, Loader2, PenLine, RotateCw } from 'lucide-react'

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ApiError, listProviderModels, type ProviderModel } from '@/lib/api'
import { cn } from '@/lib/utils'

/*
 * A dropdown of the provider's models, after Phoson-Desktop's ModelCombobox: the list
 * comes live from GET /users/me/provider-connections/{id}/models and can be searched.
 * Any ID can still be used by typing it, for models the provider does not list.
 * Nothing is saved here: the value goes to the form and its Save button.
 */

type ModelList = { status: 'loading' } | { status: 'error'; message: string } | { status: 'unsupported' } | { status: 'ready'; models: ProviderModel[] }

function listError(error: unknown) {
  if (error instanceof ApiError && error.status === 502) return error.message && error.message !== 'Provider request failed' ? error.message : 'The provider did not answer.'
  return error instanceof Error ? error.message : 'Could not load the models.'
}

export function ModelCombobox({ id, connectionId, value, onChange }: { id?: string; connectionId: number; value: string; onChange: (model: string) => void }) {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<ModelList>({ status: 'loading' })
  const [query, setQuery] = useState('')
  const [reloadKey, setReloadKey] = useState(0)

  // Loaded per account (not only on open) so the button can show the model's name.
  useEffect(() => {
    const abort = new AbortController()
    setList({ status: 'loading' })
    listProviderModels(connectionId, abort.signal)
      .then(models => setList({ status: 'ready', models }))
      .catch((error: unknown) => {
        if (abort.signal.aborted) return
        setList(error instanceof ApiError && error.status === 501 ? { status: 'unsupported' } : { status: 'error', message: listError(error) })
      })
    return () => abort.abort()
  }, [connectionId, reloadKey])

  useEffect(() => {
    if (open) setQuery('')
  }, [open])

  const models = list.status === 'ready' ? list.models : []
  const selected = models.find(model => model.id === value)
  const typed = query.trim()

  function pick(model: string) {
    onChange(model)
    setOpen(false)
  }

  return (
    <div className="space-y-1.5">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            id={id}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-label={value ? `Model: ${selected?.name ?? value}` : 'Choose a model'}
            className="flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 text-left text-xs shadow-xs transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
          >
            <span className="flex min-w-0 items-baseline gap-2">
              <span className={cn('truncate', !value && 'text-muted-foreground')}>{value ? (selected?.name ?? value) : 'Choose a model'}</span>
              {selected && selected.name !== selected.id && <span className="truncate font-mono text-[0.65rem] text-muted-foreground">{selected.id}</span>}
            </span>
            {list.status === 'loading' ? <Loader2 className="size-3.5 shrink-0 animate-spin opacity-60" /> : <ChevronDown className="size-4 shrink-0 opacity-50" />}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] min-w-64 p-0">
          <Command>
            <CommandInput placeholder="Search models or type an ID…" value={query} onValueChange={setQuery} />
            <CommandList className="max-h-[min(18rem,50vh)] overscroll-contain">
              {list.status === 'loading' && (
                <div role="status" className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
                  <Loader2 className="size-3.5 animate-spin" />
                  Loading models from the provider…
                </div>
              )}
              {list.status === 'error' && (
                <div role="alert" className="flex items-start justify-between gap-2 p-3 text-xs">
                  <span className="flex gap-1.5 text-muted-foreground">
                    <CircleAlert className="mt-px size-3.5 shrink-0 text-danger" />
                    <span>
                      Could not load models: {list.message} Type a model ID to use one.
                    </span>
                  </span>
                  <button type="button" onClick={() => setReloadKey(key => key + 1)} className="flex shrink-0 items-center gap-1 text-violet-soft hover:underline">
                    <RotateCw className="size-3" />
                    Retry
                  </button>
                </div>
              )}
              {list.status === 'unsupported' && !typed && <p className="p-3 text-xs text-muted-foreground">This provider cannot list its models yet. Type a model ID to use one.</p>}
              {list.status === 'ready' && models.length === 0 && !typed && <p className="p-3 text-xs text-muted-foreground">This account has no models available. Type a model ID to use one.</p>}
              {list.status === 'ready' && models.length > 0 && <CommandEmpty>No models match.</CommandEmpty>}
              {models.length > 0 && (
                <CommandGroup>
                  {models.map(model => (
                    <CommandItem key={model.id} value={`${model.id} ${model.name}`} onSelect={() => pick(model.id)} className="flex items-center gap-2">
                      <Check className={cn('size-3.5 shrink-0', model.id === value ? 'text-violet opacity-100' : 'opacity-0')} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs">{model.name}</div>
                        {model.name !== model.id && <div className="truncate font-mono text-[0.65rem] text-muted-foreground">{model.id}</div>}
                      </div>
                    </CommandItem>
                  ))}
                </CommandGroup>
              )}
              {/* cmdk filters by value; including the query keeps this item visible while typing. */}
              {typed && !models.some(model => model.id === typed) && (
                <CommandGroup>
                  <CommandItem value={`use ${typed}`} onSelect={() => pick(typed)} className="flex items-center gap-2">
                    <PenLine className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 truncate text-xs">
                      Use <span className="font-mono">{typed}</span>
                    </span>
                  </CommandItem>
                </CommandGroup>
              )}
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value && list.status === 'ready' && models.length > 0 && !selected && (
        <p className="flex items-center gap-1.5 text-[0.68rem] text-warning">
          <CircleAlert className="size-3.5 shrink-0" />
          Not in the provider's current list for this account.
        </p>
      )}
    </div>
  )
}
