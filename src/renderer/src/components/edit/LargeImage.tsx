// What the app says where it can't show (or work on) a large image (1.10.0:
// over 40 MP, see LARGE_IMAGE_PIXELS): why, and on the PC, Open with Windows
// and Show in folder, only for a file in the library folder (never an
// upload, a layer or a file waiting for the library: round 1 of the review).
// The file itself is always kept exactly as it is.

import { ExternalLink, FolderOpen } from 'lucide-react'
import { toast } from 'sonner'
import type { Asset } from '@shared/entities'
import { inLibrary, opensWithWindows } from '@shared/edits'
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
  text: string
  className?: string
}) {
  const open = !onPhone() && opensWithWindows(asset)
  const show = !onPhone() && inLibrary(asset)
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground',
        className
      )}
      data-large-note
    >
      <span>{text}</span>
      {(open || show) && (
        <span className="flex gap-1.5">
          {open && (
            <Button size="xs" variant="outline" onClick={() => run(api.openImageFile(asset.id))}>
              <ExternalLink /> Open with Windows
            </Button>
          )}
          {show && (
            <Button
              size="xs"
              variant="outline"
              onClick={() => run(api.showImageInFolder(asset.id))}
            >
              <FolderOpen /> Show in folder
            </Button>
          )}
        </span>
      )}
    </div>
  )
}
