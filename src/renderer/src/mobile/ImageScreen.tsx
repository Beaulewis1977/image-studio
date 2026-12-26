// One image on the phone: the picture (open full size to pinch-zoom), its
// prompt, model, size and cost, and what the phone may do with it: favorite,
// tags, rename, save to the phone (the share sheet), copy the prompt, open
// the chat it came from (where Edit, Mask edit and Variations are).

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  ChevronLeft,
  Copy,
  Download,
  FileText,
  Heart,
  Maximize2,
  MessageSquare,
  PencilLine
} from 'lucide-react'
import type { ImageDetail } from '@shared/api'
import { api, errorMessage } from '@/lib/api'
import { formatCost } from '@/lib/cost'
import { imageUrl } from '@/lib/image-url'
import { modelLabel, useCatalog } from '@/lib/models'
import { openSession } from '@/lib/store'
import { cn } from '@/lib/utils'
import { AnimatedMedia, PlayToggle } from '@/components/media/AnimatedMedia'
import { isMoving, unchecked, usePlayback } from '@/lib/playback'
import { isLargeImage, largeSize } from '@shared/edits'
import { RenameImageDialog } from '@/components/gallery/FileDialogs'
import { TagEditor } from '@/components/gallery/Labels'
import { Button } from '@/components/ui/button'

export function ImageScreen({
  id,
  readOnly,
  onClose
}: {
  id: string
  readOnly: boolean
  onClose: () => void
}) {
  const catalog = useCatalog()
  const [d, setD] = useState<ImageDetail | null>(null)
  const [renaming, setRenaming] = useState(false)
  const playback = usePlayback()
  const load = useCallback(() => {
    void api
      .imageDetail(id)
      .then(setD, (e: unknown) =>
        toast.error('Couldn’t open the image', { description: errorMessage(e) })
      )
  }, [id])
  useEffect(load, [load])
  const run = (p: Promise<unknown>, ok?: string): void =>
    void p.then(
      () => {
        load()
        if (ok) toast.success(ok)
      },
      (e: unknown) => toast.error('Couldn’t do that', { description: errorMessage(e) })
    )

  const a = d?.asset
  const large = !isMoving(a) && isLargeImage(a)
  const prompt = a?.revisedPrompt ?? a?.prompt ?? ''
  return (
    <div className="flex h-full flex-col bg-background" data-phone-image={id}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-2">
        <Button size="icon-sm" variant="ghost" aria-label="Back to the gallery" onClick={onClose}>
          <ChevronLeft />
        </Button>
        <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{a?.name ?? ''}</h1>
        {a && !readOnly && (
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={a.favorite ? 'Remove from favorites' : 'Add to favorites'}
            aria-pressed={!!a.favorite}
            onClick={() => run(api.updateImages([id], { favorite: !a.favorite }))}
          >
            <Heart className={cn(a.favorite && 'fill-current text-destructive')} />
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="checkerboard relative flex items-center justify-center">
          {a?.media === 'audio' ? (
            // An audio file added on the PC (Phase 9b): played, nothing to show.
            <audio
              src={imageUrl(id)}
              controls
              preload="metadata"
              aria-label={a.name}
              className="my-8 w-[90%]"
            />
          ) : a?.media === 'document' ? (
            // A file attached to discuss (Phase 11): never shown.
            <div className="my-8 flex flex-col items-center gap-2 text-muted-foreground">
              <FileText className="size-8" />
              <span className="text-[13px]">{a.originalName ?? a.name}</span>
            </div>
          ) : isMoving(a) ? (
            <>
              <AnimatedMedia
                playback={playback}
                src={imageUrl(id)}
                still={imageUrl(id, 'thumb-512')}
                video={a?.media === 'video'}
                alt={prompt || 'Image'}
                className="max-h-[60dvh] w-full object-contain"
              />
              <PlayToggle playback={playback} className="size-9" />
            </>
          ) : (
            // Always its on-screen preview (round 1 of the 1.10.0 review): never
            // the full file, not even before the phone knows the image's size.
            // Full size and Save to phone get the file.
            <img
              src={imageUrl(id, 'thumb-512')}
              alt={prompt || 'Image'}
              // Checked as its picture was made: does it move (its Play button)?
              onLoad={() => unchecked(a) && load()}
              className="max-h-[60dvh] w-full object-contain"
              {...(large ? { 'data-shown-smaller': true } : {})}
            />
          )}
        </div>
        {large && a && (
          <p className="px-4 pt-3 text-[12.5px] text-muted-foreground" data-phone-smaller>
            Shown smaller on the phone ({largeSize(a)}). Save it to the phone to see it full size.
          </p>
        )}
        {a && (
          <div className="space-y-4 p-4">
            <div className="flex flex-wrap gap-2">
              {a.media !== 'document' && (
                <>
                  {!large && (
                    <Button variant="outline" onClick={() => window.open(imageUrl(id), '_blank')}>
                      <Maximize2 /> Full size
                    </Button>
                  )}
                  <Button variant="outline" onClick={() => run(api.saveImageCopy(id))}>
                    <Download /> Save to phone
                  </Button>
                </>
              )}
              {!readOnly && (
                <Button variant="outline" onClick={() => setRenaming(true)}>
                  <PencilLine /> Rename
                </Button>
              )}
              {d?.session?.title && (
                <Button
                  variant="outline"
                  onClick={() => openSession(d.session!.id, d.session!.messageId)}
                >
                  <MessageSquare /> Open its chat
                </Button>
              )}
            </div>
            {prompt && (
              <section>
                <div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                  {a.revisedPrompt ? 'Prompt used' : 'Prompt'}
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => run(api.copyText(prompt), 'Prompt copied')}
                  >
                    <Copy /> Copy
                  </Button>
                </div>
                <p className="text-[14px] leading-relaxed whitespace-pre-wrap" data-phone-prompt>
                  {prompt}
                </p>
              </section>
            )}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
              {a.imageRef && (
                <>
                  <dt className="text-muted-foreground">Model</dt>
                  <dd>{modelLabel(catalog, a.imageRef)}</dd>
                </>
              )}
              {a.width && (
                <>
                  <dt className="text-muted-foreground">Size</dt>
                  <dd>
                    {a.width} × {a.height}
                  </dd>
                </>
              )}
              {a.cost && (
                <>
                  <dt className="text-muted-foreground">Cost</dt>
                  <dd>{formatCost(a.cost)}</dd>
                </>
              )}
              {d.project && (
                <>
                  <dt className="text-muted-foreground">Project</dt>
                  <dd>{d.project.name}</dd>
                </>
              )}
            </dl>
            {!readOnly && (
              <section>
                <div className="mb-1 text-xs text-muted-foreground">Tags</div>
                <TagEditor
                  tags={a.tags ?? []}
                  onChange={(tags) => run(api.updateImages([id], { setTags: tags }))}
                />
              </section>
            )}
          </div>
        )}
      </div>
      {renaming && a && (
        <RenameImageDialog
          id={id}
          name={a.name}
          onClose={(renamed) => {
            setRenaming(false)
            if (renamed) load()
          }}
        />
      )}
    </div>
  )
}
