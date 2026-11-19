// An image in a reply: a progress card with the partial preview while it's
// made, then the image, with its actions (open full size with zoom and pan,
// copy the image or the prompt, the revised prompt, open in folder, save a
// copy). Edit, mask edit, variations, references and lineage arrive in Phase 3.

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  Copy,
  Download,
  FolderOpen,
  ImageOff,
  Loader2,
  Maximize2,
  MessageSquareQuote,
  RotateCcw,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import type { ReplyImage } from '@shared/chat'
import type { Asset } from '@shared/entities'
import { api, errorMessage } from '@/lib/api'
import { useChats } from '@/lib/chat'
import { modelLabel, useCatalog } from '@/lib/models'
import { formatCost } from '@/lib/cost'
import { Button } from '../ui/button'
import { Dialog as D } from 'radix-ui'
import { Dialog, DialogContent } from '../ui/dialog'
import { Tooltip } from '../ui/tooltip'

const assetUrl = (id: string): string => `studio-asset://${id}`

function Action({
  label,
  icon,
  onClick
}: {
  label: string
  icon: React.ReactNode
  onClick: () => void
}) {
  return (
    <Tooltip content={label}>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={label}
        onClick={onClick}
        className="bg-popover/80 backdrop-blur"
      >
        {icon}
      </Button>
    </Tooltip>
  )
}

const run = (p: Promise<unknown>, ok?: string): void => {
  p.then(
    () => ok && toast.success(ok),
    (e: unknown) => toast.error('Didn’t work', { description: errorMessage(e) })
  )
}

function Viewer({
  asset,
  open,
  onOpenChange
}: {
  asset: Asset
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number } | null>(null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="h-[90vh] w-[90vw] max-w-none p-0" aria-describedby={undefined}>
        <D.Title className="sr-only">{asset.name}</D.Title>
        <div
          className="relative h-full w-full cursor-grab overflow-hidden bg-[repeating-conic-gradient(var(--secondary)_0%_25%,transparent_0%_50%)] bg-[length:16px_16px] active:cursor-grabbing"
          onWheel={(e) =>
            setZoom((z) => Math.min(8, Math.max(0.25, z * (e.deltaY < 0 ? 1.15 : 1 / 1.15))))
          }
          onPointerDown={(e) => {
            drag.current = { x: e.clientX - pan.x, y: e.clientY - pan.y }
            ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
          }}
          onPointerMove={(e) => {
            if (drag.current)
              setPan({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })
          }}
          onPointerUp={() => {
            drag.current = null
          }}
          onDoubleClick={() => {
            setZoom(1)
            setPan({ x: 0, y: 0 })
          }}
        >
          <img
            src={assetUrl(asset.id)}
            alt={asset.prompt ?? asset.name}
            draggable={false}
            className="absolute top-1/2 left-1/2 max-h-full max-w-full select-none"
            style={{
              transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) scale(${zoom})`
            }}
          />
          <div className="absolute right-3 bottom-3 flex gap-1 rounded-lg border border-border bg-popover p-1 shadow">
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Zoom out"
              onClick={() => setZoom((z) => Math.max(0.25, z / 1.25))}
            >
              <ZoomOut />
            </Button>
            <span className="w-12 self-center text-center text-2xs tabular-nums">
              {Math.round(zoom * 100)}%
            </span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Zoom in"
              onClick={() => setZoom((z) => Math.min(8, z * 1.25))}
            >
              <ZoomIn />
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Fit"
              onClick={() => {
                setZoom(1)
                setPan({ x: 0, y: 0 })
              }}
            >
              <RotateCcw />
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function ImageCard({ item, messageId }: { item: ReplyImage; messageId: string }) {
  const catalog = useCatalog()
  const partial = useChats((s) => s.partials[`${messageId}:${item.key}`])
  const [asset, setAsset] = useState<Asset | null>(null)
  const [open, setOpen] = useState(false)
  const [showRevised, setShowRevised] = useState(false)

  useEffect(() => {
    if (item.status !== 'done' || !item.assetId) return
    let live = true
    void api.getAsset(item.assetId).then((a) => {
      if (live) setAsset(a)
    })
    return () => {
      live = false
    }
  }, [item.status, item.assetId, item.waitingForLibrary])

  if (item.status === 'failed')
    return (
      <div
        className="flex w-[280px] flex-col items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-center"
        data-image-card="failed"
      >
        <ImageOff className="size-5 text-destructive" />
        <div className="text-[13px] font-medium">
          {item.error?.title ?? 'The image wasn’t made'}
        </div>
        {item.error?.message && (
          <div className="text-2xs text-muted-foreground">{item.error.message}</div>
        )}
      </div>
    )

  if (item.status === 'pending' || !item.assetId)
    return (
      <div
        className="relative flex aspect-square w-[280px] items-center justify-center overflow-hidden rounded-xl border border-border bg-secondary"
        data-image-card="pending"
      >
        {partial && (
          <img
            src={partial}
            alt="Preview"
            className="absolute inset-0 size-full object-cover opacity-80 blur-[1px]"
          />
        )}
        <div className="relative flex items-center gap-2 rounded-full bg-popover/90 px-3 py-1.5 text-2xs shadow">
          <Loader2 className="size-3.5 animate-spin" />
          Making the image{item.model ? ` with ${modelLabel(catalog, item.model)}` : ''}…
        </div>
      </div>
    )

  const prompt = item.revisedPrompt ?? item.prompt ?? asset?.prompt ?? ''
  return (
    <figure className="group relative w-fit max-w-full" data-image-card="done">
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="block overflow-hidden rounded-xl border border-border bg-secondary focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
        aria-label="Open full size"
      >
        <img
          src={assetUrl(item.assetId)}
          alt={prompt || 'Generated image'}
          loading="lazy"
          className="block max-h-[420px] max-w-[min(100%,520px)] object-contain"
        />
      </button>
      <div className="absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <Action label="Open full size" icon={<Maximize2 />} onClick={() => setOpen(true)} />
        <Action
          label="Copy image"
          icon={<Copy />}
          onClick={() => run(api.copyImage(item.assetId!), 'Image copied')}
        />
        {prompt && (
          <Action
            label="Copy prompt"
            icon={<MessageSquareQuote />}
            onClick={() => run(api.copyText(prompt), 'Prompt copied')}
          />
        )}
        <Action
          label="Show in folder"
          icon={<FolderOpen />}
          onClick={() => run(api.showImageInFolder(item.assetId!))}
        />
        <Action
          label="Save a copy…"
          icon={<Download />}
          onClick={() => run(api.saveImageCopy(item.assetId!))}
        />
      </div>
      <figcaption className="mt-1 flex flex-wrap items-center gap-x-2 text-2xs text-muted-foreground">
        <span>{modelLabel(catalog, item.model)}</span>
        {asset?.width && (
          <span>
            {asset.width} × {asset.height}
          </span>
        )}
        {asset?.cost && (
          <span
            title={
              asset.cost.estimated
                ? 'An estimate (the provider didn’t report this image’s usage)'
                : undefined
            }
          >
            {formatCost(asset.cost)}
            {asset.cost.estimated ? ' (estimate)' : ''}
          </span>
        )}
        {item.waitingForLibrary && (
          <span className="text-warning">Saved in the app; waiting for your library folder</span>
        )}
        {item.capTool && (
          <span
            data-cap-tool
            title="The built-in image tool’s prompt can’t be bounded, so the cap uses the app’s own tool"
          >
            Made with the app’s image tool because the daily cap is on
          </span>
        )}
        {item.revisedPrompt && (
          <button
            type="button"
            className="underline-offset-2 hover:text-foreground hover:underline"
            onClick={() => setShowRevised((v) => !v)}
          >
            {showRevised ? 'Hide the prompt used' : 'Prompt used'}
          </button>
        )}
      </figcaption>
      {showRevised && item.revisedPrompt && (
        <div
          className="mt-1 max-w-[520px] rounded-lg border border-border bg-secondary px-3 py-2 text-[12.5px]"
          data-revised-prompt
        >
          <div className="selectable">{item.revisedPrompt}</div>
          <button
            type="button"
            className="mt-1 text-2xs text-primary hover:underline"
            onClick={() => run(api.copyText(item.revisedPrompt!), 'Prompt copied')}
          >
            Copy
          </button>
        </div>
      )}
      {/* A new viewer each time it opens: zoom and pan start fresh. */}
      {asset && open && <Viewer asset={asset} open={open} onOpenChange={setOpen} />}
    </figure>
  )
}
