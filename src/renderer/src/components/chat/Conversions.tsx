// Under an image in the chat: the conversions made from it (Convert…, Phase 7),
// each as a full image card with its menu, and a progress card while one is
// being made. Found from the image's lineage (a conversion records the image
// it came from), so a conversion made from the gallery shows here too, and
// nothing about the chat itself changes.

import { useEffect, useState, type ReactNode } from 'react'
import { Film, Loader2, Square } from 'lucide-react'
import { conversionIds } from '@shared/edits'
import type { ConvertJob } from '@shared/recipe'
import { api, errorMessage } from '@/lib/api'
import { toast } from 'sonner'
import { Button } from '../ui/button'

/** The image's conversions (ids, oldest first) and the ones being made now. */
export function useConversions(assetId: string): { ids: string[]; running: ConvertJob[] } {
  const [ids, setIds] = useState<string[]>([])
  const [running, setRunning] = useState<ConvertJob[]>([])
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let live = true
    api.lineage(assetId).then(
      (t) => live && setIds(conversionIds(t, assetId)),
      () => live && setIds([])
    )
    return () => {
      live = false
    }
  }, [assetId, reload])

  useEffect(() => {
    let live = true
    const mine = (j: ConvertJob): boolean => j.inputs[0] === assetId
    void api.convertJobs().then(
      (list) => live && setRunning(list.filter((j) => mine(j) && j.state === 'running')),
      () => undefined
    )
    const off = api.onConvertChanged((j) => {
      if (!live || !mine(j)) return
      setRunning((list) => {
        const rest = list.filter((x) => x.id !== j.id)
        return j.state === 'running' ? [...rest, j] : rest
      })
      if (j.state === 'done') setReload((n) => n + 1)
    })
    return () => {
      live = false
      off()
    }
  }, [assetId])

  return { ids, running }
}

export function Conversions({
  assetId,
  card
}: {
  assetId: string
  /** The image card for one conversion (the chat's ImageCard). */
  card: (id: string) => ReactNode
}) {
  const { ids, running } = useConversions(assetId)
  if (!ids.length && !running.length) return null
  return (
    <div
      className="ml-3 flex flex-col gap-2 border-l-2 border-border pl-3"
      data-conversions
      aria-label="Converted from this image"
    >
      {ids.map((id) => (
        <div key={id}>{card(id)}</div>
      ))}
      {running.map((j) => (
        <div
          key={j.id}
          className="flex w-[280px] items-center gap-2 rounded-xl border border-border bg-secondary px-3 py-2.5 text-2xs"
          data-conversion-running
        >
          <Loader2 className="size-3.5 shrink-0 animate-spin" />
          <Film className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">
            Converting to {j.label}… {Math.round(j.progress * 100)}%
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Stop converting"
            onClick={() =>
              void api
                .convertCancel(j.id)
                .catch((e: unknown) =>
                  toast.error('Couldn’t stop it', { description: errorMessage(e) })
                )
            }
          >
            <Square />
          </Button>
        </div>
      ))}
    </div>
  )
}
