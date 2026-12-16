// What the app says where it can't show (or work on) a large image (1.10.0:
// over 40 MP, see LARGE_IMAGE_PIXELS): why, and on the PC, Open with Windows
// and Show in folder. The file itself is always kept exactly as it is.

import { ExternalLink, FolderOpen } from 'lucide-react'
import { toast } from 'sonner'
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
  assetId,
  text,
  className
}: {
  assetId: string
  text: string
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground',
        className
      )}
      data-large-note
    >
      <span>{text}</span>
      {!onPhone() && (
        <span className="flex gap-1.5">
          <Button size="xs" variant="outline" onClick={() => run(api.openImageFile(assetId))}>
            <ExternalLink /> Open with Windows
          </Button>
          <Button size="xs" variant="outline" onClick={() => run(api.showImageInFolder(assetId))}>
            <FolderOpen /> Show in folder
          </Button>
        </span>
      )}
    </div>
  )
}
