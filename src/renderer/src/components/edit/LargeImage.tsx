// What the app says where it can't show (or work on) a large image (1.10.0:
// over 40 MP, see LARGE_IMAGE_PIXELS): why, and on the PC, Show in folder,
// only for a file in the library folder (never an upload, a layer or a file
// waiting for the library: round 1 of the review). Show in folder selects the
// file in Explorer, from where you can open it in another app; the app itself
// never opens it (Open with Windows was taken out in round 2 of the review).
// The file itself is always kept exactly as it is.

import { FolderOpen } from 'lucide-react'
import { toast } from 'sonner'
import type { Asset } from '@shared/entities'
import { inLibrary } from '@shared/edits'
import { api, errorMessage } from '@/lib/api'
import { onPhone } from '@/lib/platform'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'

const run = (p: Promise<unknown>): void => {
  p.then(
    () => undefined,
    (e: unknown) => toast.error('Didn’t work', { description: errorMessage(e) })
  )
}

export function LargeImageNote({
  asset,
  text,
  className
}: {
  asset: Asset
  /** What it says: a line, or one that points to Show in folder when it's offered. */
  text: string | ((showInFolder: boolean) => string)
  className?: string
}) {
  // Show in folder: on the PC, for a file in the library folder only.
  const show = !onPhone() && inLibrary(asset)
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground',
        className
      )}
      data-large-note
    >
      <span>{typeof text === 'string' ? text : text(show)}</span>
      {show && (
        <Button size="xs" variant="outline" onClick={() => run(api.showImageInFolder(asset.id))}>
          <FolderOpen /> Show in folder
        </Button>
      )}
    </div>
  )
}
