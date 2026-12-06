// Settings → Batch (Phase 15): the main folder batch jobs get their own
// folders in. The batch budget's row is BatchBudgetField (BillingSettings).

import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { useApp } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Row } from './page'

export function BatchFolder() {
  const info = useApp((s) => s.info)
  const folder = useApp((s) => s.settings.batch?.folder ?? null)
  const set = useApp((s) => s.set)
  const choose = async (): Promise<void> => {
    try {
      const picked = await api.batchChooseFolder()
      if (picked) set({ settings: await api.getSettings() })
    } catch (e) {
      toast.error('Couldn’t change the folder', { description: errorMessage(e) })
    }
  }
  return (
    <Row
      stack
      label="Main folder"
      hint="Every batch job gets its own folder inside it, named after the job (never an existing folder)."
    >
      <div className="flex max-w-[620px] items-center gap-2">
        <span
          className="selectable flex h-8 min-w-0 flex-1 items-center truncate rounded-md border border-border bg-surface px-2.5 font-mono text-xs"
          data-batch-folder
        >
          {folder ?? 'Not chosen yet'}
        </span>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void choose()}
          disabled={info?.fixtures && !!folder}
          title={info?.fixtures && folder ? 'Fixtures mode keeps its own folder' : undefined}
        >
          {folder ? 'Change folder…' : 'Choose folder…'}
        </Button>
      </div>
    </Row>
  )
}
