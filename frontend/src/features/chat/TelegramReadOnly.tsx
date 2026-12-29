import { Square } from 'lucide-react'

import { ChannelIcon } from '@/components/channel-icon'
import { Button } from '@/components/ui/button'

/** In place of the composer: a Telegram conversation is read here and answered there. */
export function TelegramReadOnly({ onStop, stopping = false }: { onStop?: () => void; stopping?: boolean }) {
  return (
    <div className="mx-auto mb-4 flex w-full max-w-3xl items-center gap-2 px-4">
      <p className="flex flex-1 items-center justify-center gap-2 rounded-xl border border-hairline px-4 py-3 text-xs text-muted-foreground">
        <ChannelIcon channel="telegram" size={14} />
        This conversation is read-only here. Reply in Telegram.
      </p>
      {onStop && (
        <Button type="button" variant="outline" size="sm" onClick={onStop} disabled={stopping}>
          <Square className="size-3 fill-current" />
          Stop
        </Button>
      )}
    </div>
  )
}
