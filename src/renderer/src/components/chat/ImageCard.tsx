// An image in a reply: a progress card with the partial preview while it's
// made, then the image, with its actions: open full size (zoom, pan, and its
// versions), edit it (into the composer), mask edit and mark up (the editor),
// variations, regenerate and remove background (each shows its estimate
// first), use it as a reference, show its lineage, copy the image or the
// prompt, the revised prompt, open in folder, save a copy. Drag it onto the
// composer to use it as a reference. Transparent pixels show on a checkerboard.

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  Brush,
  Copy,
  Download,
  Eraser,
  FolderOpen,
  GitBranch,
  Highlighter,
  ImageOff,
  ImagePlus,
  Layers,
  Loader2,
  Maximize2,
  MessageSquareQuote,
  MoreHorizontal,
  Pencil,
  RefreshCw,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '../ui/dropdown-menu'
import { ASSET_DRAG, fromAsset, sendToComposer, assetUrl } from '@/lib/attachments'
import type { ImageAction } from '@shared/chat'
import { ImageActionDialog } from '../edit/ImageActionDialog'
import { LineageDialog, LineageTree } from '../edit/LineageTree'
import type { LineageTree as Tree } from '@shared/edits'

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
  asset: first,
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
  // Its versions, when it has any: pick one to see it here.
  const [tree, setTree] = useState<Tree | null>(null)
  const [shown, setShown] = useState(first.id)
  useEffect(() => {
    let live = true
    void api.lineage(first.id).then((t) => live && setTree(t && t.count > 1 ? t : null))
    return () => {
      live = false
    }
  }, [first.id])
  const asset = { ...first, id: shown }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[90vh] w-[90vw] max-w-none p-0" aria-describedby={undefined}>
        <D.Title className="sr-only">{first.name}</D.Title>
        {tree && (
          <aside
            className="w-[240px] shrink-0 overflow-y-auto border-r border-border p-2"
            aria-label="Versions"
            data-viewer-versions
          >
            <div className="mb-1 px-1 text-2xs font-medium tracking-wide text-subtle-foreground uppercase">
              Versions
            </div>
            <LineageTree
              tree={tree}
              selected={shown}
              onSelect={(id) => {
                setShown(id)
                setZoom(1)
                setPan({ x: 0, y: 0 })
              }}
            />
          </aside>
        )}
        <div
          className="checkerboard relative h-full min-w-0 flex-1 cursor-grab overflow-hidden active:cursor-grabbing"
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
            alt={first.prompt ?? first.name}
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

export function ImageCard({
  item,
  messageId,
  sessionId
}: {
  item: ReplyImage
  messageId: string
  /** The chat it's in (its composer gets "Edit", "Use as reference"…). */
  sessionId?: string
}) {
  const catalog = useCatalog()
  const partial = useChats((s) => s.partials[`${messageId}:${item.key}`])
  const [asset, setAsset] = useState<Asset | null>(null)
  const [open, setOpen] = useState(false)
  const [showRevised, setShowRevised] = useState(false)
  const [action, setAction] = useState<ImageAction['kind'] | null>(null)
  const [lineage, setLineage] = useState(false)
  const toComposer = (role: 'edit' | 'reference', openMask?: 'mask' | 'markup'): void => {
    if (!asset || !sessionId) return
    sendToComposer(sessionId, fromAsset(asset, role), openMask ? { openMask } : undefined)
    if (!openMask)
      toast(role === 'edit' ? 'In the composer: say what to change' : 'Added as a reference')
    document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')?.focus()
  }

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
        className="checkerboard block overflow-hidden rounded-xl border border-border focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
        aria-label="Open full size"
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData(ASSET_DRAG, item.assetId!)
          e.dataTransfer.effectAllowed = 'copy'
        }}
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
        {sessionId && <Action label="Edit" icon={<Pencil />} onClick={() => toComposer('edit')} />}
        <Action
          label="Copy image"
          icon={<Copy />}
          onClick={() => run(api.copyImage(item.assetId!), 'Image copied')}
        />
        <DropdownMenu>
          <Tooltip content="More">
            <DropdownMenuTrigger asChild>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="More actions"
                className="bg-popover/80 backdrop-blur"
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
          </Tooltip>
          <DropdownMenuContent align="end" data-image-menu>
            {sessionId && (
              <>
                <DropdownMenuItem onSelect={() => toComposer('edit', 'mask')}>
                  <Brush /> Mask edit…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => toComposer('edit', 'markup')}>
                  <Highlighter /> Mark up…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setAction('variation')}>
                  <Layers /> Variations…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setAction('regenerate')}>
                  <RefreshCw /> Regenerate…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setAction('background')}>
                  <Eraser /> Remove background…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => toComposer('reference')}>
                  <ImagePlus /> Use as reference
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem onSelect={() => setLineage(true)}>
              <GitBranch /> Versions (lineage)
            </DropdownMenuItem>
            {prompt && (
              <DropdownMenuItem onSelect={() => run(api.copyText(prompt), 'Prompt copied')}>
                <MessageSquareQuote /> Copy prompt
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => run(api.showImageInFolder(item.assetId!))}>
              <FolderOpen /> Show in folder
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => run(api.saveImageCopy(item.assetId!))}>
              <Download /> Save a copy…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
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
      {asset && action && sessionId && (
        <ImageActionDialog
          sessionId={sessionId}
          asset={asset}
          kind={action}
          open
          onOpenChange={(o) => !o && setAction(null)}
        />
      )}
      {lineage && (
        <LineageDialog assetId={item.assetId} open onOpenChange={(o) => !o && setLineage(false)} />
      )}
    </figure>
  )
}
