// An image in a reply: a progress card with the partial preview while it's
// made, then the image, with its actions: open full size (zoom, pan, and its
// versions), edit it (into the composer), mask edit and mark up (the editor),
// variations, regenerate and remove background (each shows its estimate
// first), use it as a reference, show its lineage, copy the image or the
// prompt, the revised prompt, rename (the file too), open in folder, save a
// copy. Drag it onto the composer to use it as a reference. Transparent
// pixels show on a checkerboard.

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  Brush,
  Code,
  Copy,
  Download,
  Eraser,
  Film,
  FolderOpen,
  GitBranch,
  Highlighter,
  ImageOff,
  ImagePlus,
  Images,
  Library,
  Layers,
  Loader2,
  Maximize2,
  MessageSquareQuote,
  MoreHorizontal,
  Pencil,
  PencilLine,
  RefreshCw,
  RotateCcw,
  Star,
  Tags,
  Trash2,
  Sparkles,
  FileSearch,
  Printer
} from 'lucide-react'
import { PrintSaveDialog } from '../print/PrintSaveDialog'
import {
  ANIMATE_WHILE_DRAWING,
  isCodeDrawing,
  keptCheckLine,
  type KeepInfo,
  type ReplyImage
} from '@shared/chat'
import type { Asset } from '@shared/entities'
import { api, errorMessage } from '@/lib/api'
import { useChats } from '@/lib/chat'
import { modelLabel, useCatalog } from '@/lib/models'
import { formatCost } from '@/lib/cost'
import { Button } from '../ui/button'
import { Switch } from '../ui/checkbox'
import { cn } from '@/lib/utils'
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
import { LineageDialog } from '../edit/LineageTree'
import { AddToCollectionDialog, TagsDialog } from '../gallery/Labels'
import { RenameImageDialog } from '../gallery/FileDialogs'
import { revealImage } from '@/lib/gallery'
import { useApp } from '@/lib/store'
import { Viewer } from '../edit/Viewer'
import { onPhone } from '@/lib/platform'
import { showInPhoneGallery } from '@/lib/phone-nav'
import { imageUrl } from '@/lib/image-url'
import { AnimatedMedia, PlayToggle } from '../media/AnimatedMedia'
import { ConvertPanel } from '../media/ConvertPanel'
import { SvgCodeDialog, TooComplexLine } from '../media/SvgCode'
import { animateInComposer, useAnimateBlocked } from '@/lib/animate'
import { isMoving, unchecked, usePlayback } from '@/lib/playback'
import { OUTPUTS, type OutputFormat } from '@shared/recipe'
import { inLibrary, isLargeImage, largeSize } from '@shared/edits'
import { Conversions } from './Conversions'
import { WhatWasSent } from './WhatWasSent'
import { Dialog, DialogContent, DialogHeader } from '../ui/dialog'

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

/**
 * A video's size in its card (at most 520 × 420, never wider than the chat):
 * set from its own width and height, so the card is exactly as wide as the
 * clip. A max-width in % alone left the card at the clip's full width with a
 * transparent strip beside it (real-data check of PR #28).
 */
function videoBox(w: number | undefined, h: number | undefined): React.CSSProperties | undefined {
  if (!w || !h) return undefined
  const s = Math.min(1, 520 / w, 420 / h)
  return { width: Math.round(w * s), maxWidth: '100%', height: 'auto', aspectRatio: `${w} / ${h}` }
}

const run = (p: Promise<unknown>, ok?: string): void => {
  p.then(
    () => ok && toast.success(ok),
    (e: unknown) => toast.error('Didn’t work', { description: errorMessage(e) })
  )
}

export function ImageCard({
  item,
  messageId,
  sessionId,
  replyWorking
}: {
  item: ReplyImage
  messageId: string
  /** The chat it's in (its composer gets "Edit", "Use as reference"…). */
  sessionId?: string
  /**
   * Its reply is still under way. When it finishes, the card reads its image
   * again: a reply with several images writes their costs only once every
   * one of them is saved (1.8.3).
   */
  replyWorking?: boolean
}) {
  // Keep outside the mask (Phase 14c; a button on a masked edit's result, PC
  // only): the kept version is found in the gallery (its lineage), shown
  // first, the model's own one a click away.
  const phone = onPhone()
  const [showModel, setShowModel] = useState(false)
  const [keeping, setKeeping] = useState(false)
  const [info, setInfo] = useState<KeepInfo | null>(null)
  const [why, setWhy] = useState<string | null>(null)
  const doneId = item.status === 'done' ? item.assetId : undefined
  const converted = item.key.startsWith('convert:')
  useEffect(() => {
    if (phone || !doneId || converted) return
    let live = true
    api.keepInfo(doneId).then(
      (r) => live && setInfo(r),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [doneId, phone, converted])
  const keptId = info?.keptId
  // Any saved image that went with a mask (independent of its reply).
  const canKeep = !!info?.masked && !keptId
  const keepNow = (): void => {
    if (!doneId) return
    setKeeping(true)
    api
      .keepOutsideMask(doneId)
      .then(
        (r) => {
          if (!r) return
          if ('why' in r) return setWhy(r.why)
          setWhy(null)
          setShowModel(false)
          setInfo({
            masked: true,
            keptId: r.keptId,
            checked: r.checked,
            comparedWith: r.comparedWith
          })
          if (r.already) toast('Already kept outside the mask: showing it.')
        },
        (e: unknown) => toast.error('Couldn’t keep it', { description: errorMessage(e) })
      )
      .finally(() => setKeeping(false))
  }
  const shown = keptId && !showModel ? { ...item, assetId: keptId } : item
  // Its conversions (Convert…) show under it, each with this same card.
  const card = (
    <ImageCardInner
      item={shown}
      messageId={messageId}
      {...(sessionId ? { sessionId } : {})}
      replyWorking={!!replyWorking}
    />
  )
  if (item.status !== 'done' || !item.assetId) return card
  return (
    <div className="flex w-fit max-w-full flex-col gap-2" data-image-family>
      {card}
      {(keptId || canKeep || why) && (
        <div
          className="flex max-w-[512px] items-center gap-2 text-2xs"
          data-keep-line={keptId ? 'kept' : why ? 'not-kept' : 'none'}
        >
          {(keptId || why) && (
            <span className={keptId ? 'text-muted-foreground' : 'text-warning'}>
              {keptId ? keptCheckLine(info?.checked ?? 0, info?.comparedWith) : why}
            </span>
          )}
          {canKeep && (
            <Button
              size="xs"
              variant="outline"
              className="shrink-0"
              disabled={keeping}
              onClick={keepNow}
              data-keep-button
            >
              {keeping ? 'Keeping…' : 'Keep outside the mask'}
            </Button>
          )}
          {keptId && (
            <label className="ml-auto flex shrink-0 items-center gap-1.5">
              <Switch
                checked={showModel}
                onCheckedChange={setShowModel}
                aria-label="Show the model’s own result"
              />
              Model’s result
            </label>
          )}
        </div>
      )}
      <Conversions
        assetId={shown.assetId!}
        card={(id) => (
          <ImageCard
            item={{ type: 'image', key: `convert:${id}`, at: 0, status: 'done', assetId: id }}
            messageId={messageId}
            {...(sessionId ? { sessionId } : {})}
          />
        )}
      />
    </div>
  )
}

/** A conversion's caption: what it was made into ("MP4 (H.264)"), on this PC. */
function convertedLabel(a: Asset): string {
  const fmt = (a.options?.convert as { output?: { format?: string } } | undefined)?.output?.format
  const spec = fmt && fmt in OUTPUTS ? OUTPUTS[fmt as OutputFormat] : undefined
  return `Converted to ${spec?.label ?? a.format.toUpperCase()} on this PC (free)`
}

function ImageCardInner({
  item,
  messageId,
  sessionId: chatId,
  replyWorking = false
}: {
  item: ReplyImage
  messageId: string
  sessionId?: string
  replyWorking?: boolean
}) {
  const catalog = useCatalog()
  const phone = onPhone()
  const partial = useChats((s) => s.partials[`${messageId}:${item.key}`])
  const [asset, setAsset] = useState<Asset | null>(null)
  const playback = usePlayback()
  const [converting, setConverting] = useState(false)
  const [printing, setPrinting] = useState(false)
  const [open, setOpen] = useState(false)
  const [showRevised, setShowRevised] = useState(false)
  const [action, setAction] = useState<ImageAction['kind'] | null>(null)
  const [lineage, setLineage] = useState(false)
  /** "What was sent" (Phase 14a). */
  const [sentOpen, setSentOpen] = useState(false)
  const [collect, setCollect] = useState(false)
  const [tagging, setTagging] = useState(false)
  const [renaming, setRenaming] = useState(false)
  /** The image's record isn't there (moved to the Trash from the gallery). */
  const [gone, setGone] = useState(false)
  const [reload, setReload] = useState(0)
  /** Times the picture has loaded (an SVG's drawing check is known then). */
  const [loaded, setLoaded] = useState(0)
  const [code, setCode] = useState(false)
  // A video (a conversion) can't go to an image model: no Edit, mask, markup,
  // variations, regenerate, background or reference for it.
  const sessionId = asset?.media === 'video' ? undefined : chatId
  // Its Create is Code drawing: Animate isn't available, the drawing can move by itself.
  const noAnimate = useAnimateBlocked(sessionId)
  const converted = asset?.lineage?.kind === 'convert'
  // The chat model drew it as code (1.14.0): changed as code too, never by an image model.
  const drawn = isCodeDrawing(asset)
  const svg = !!asset?.mime?.includes('svg')
  const changeDrawing = (): void => {
    if (!asset || !sessionId) return
    animateInComposer(sessionId, { sourceId: asset.id, name: asset.name, change: true })
    toast('In the composer: say what to change')
    document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')?.focus()
  }
  const toComposer = (role: 'edit' | 'reference', openMask?: 'mask' | 'markup'): void => {
    if (!asset || !sessionId) return
    sendToComposer(sessionId, fromAsset(asset, role), openMask ? { openMask } : undefined)
    if (!openMask)
      toast(role === 'edit' ? 'In the composer: say what to change' : 'Added as a reference')
    document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')?.focus()
  }

  // Read again when the reply finishes (replyWorking turns false): its costs are there by then.
  useEffect(() => {
    if (item.status !== 'done' || !item.assetId) return
    let live = true
    void api.getAsset(item.assetId).then((a) => {
      if (!live) return
      setAsset(a)
      setGone(!a)
    })
    return () => {
      live = false
    }
  }, [item.status, item.assetId, item.waitingForLibrary, reload, replyWorking])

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

  if (gone)
    return (
      <div
        className="flex w-[280px] flex-col items-center gap-2 rounded-xl border border-border bg-secondary p-4 text-center"
        data-image-card="trashed"
      >
        <Trash2 className="size-5 text-muted-foreground" />
        <div className="text-[13px] font-medium">This image is in the Trash</div>
        {phone ? (
          <div className="text-2xs text-muted-foreground">Restore it on the PC.</div>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void api.restoreImage(item.assetId!).then(
                (r) => {
                  if (r.unavailable.length)
                    toast.error('Its file isn’t available', {
                      description: 'Reconnect its drive and try again.'
                    })
                  setReload((n) => n + 1)
                },
                (e: unknown) => toast.error('Couldn’t restore', { description: errorMessage(e) })
              )
            }
          >
            <RotateCcw /> Restore
          </Button>
        )}
      </div>
    )

  const prompt = item.revisedPrompt ?? item.prompt ?? asset?.prompt ?? ''
  const large = !isMoving(asset) && isLargeImage(asset)
  return (
    <figure className="group relative w-fit max-w-full" data-image-card="done">
      {code && asset && <SvgCodeDialog asset={asset} onOpenChange={setCode} />}
      {/* The picture and its Pause button (on the picture, not over the caption). */}
      <div className="relative">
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
          {isMoving(asset) ? (
            <AnimatedMedia
              playback={playback}
              src={assetUrl(item.assetId)}
              still={imageUrl(item.assetId, 'thumb-512')}
              video={asset?.media === 'video'}
              alt={prompt || 'Generated image'}
              loading="lazy"
              className="block max-h-[420px] max-w-[min(100%,520px)] object-contain"
              style={asset?.media === 'video' ? videoBox(asset.width, asset.height) : undefined}
              onLoad={() => setLoaded((n) => n + 1)}
            />
          ) : (
            <img
              // Always its on-screen preview (round 1 of the 1.10.0 review): the
              // card never asks for the full file, not even before it knows the
              // image's size. The viewer, a click away, shows it full size.
              src={imageUrl(item.assetId, 'thumb-512')}
              alt={prompt || 'Generated image'}
              loading="lazy"
              onLoad={() => {
                setLoaded((n) => n + 1)
                // Checked as its picture was made: does it move (its Play button)?
                if (unchecked(asset)) setReload((n) => n + 1)
              }}
              className="block max-h-[420px] max-w-[min(100%,520px)] object-contain"
              {...(large ? { 'data-shown-smaller': true } : {})}
            />
          )}
        </button>
        {isMoving(asset) && <PlayToggle playback={playback} />}
      </div>
      <TooComplexLine asset={asset} loaded={loaded} />
      {large && asset && (
        <p className="mt-1 text-[11.5px] text-muted-foreground" data-card-smaller>
          {phone
            ? `Shown smaller on the phone (${largeSize(asset)}). Save it to the phone to see it full size.`
            : `Shown smaller here (${largeSize(asset)}). Open it to see it full size.`}
        </p>
      )}
      <div className="absolute top-2 right-2 flex gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
        <Action label="Open full size" icon={<Maximize2 />} onClick={() => setOpen(true)} />
        {sessionId && !drawn && (
          <Action label="Edit" icon={<Pencil />} onClick={() => toComposer('edit')} />
        )}
        {sessionId && drawn && (
          <Action label="Change this drawing" icon={<Pencil />} onClick={changeDrawing} />
        )}
        {asset && (
          <Tooltip content={asset.favorite ? 'Remove from favorites' : 'Add to favorites'}>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Favorite"
              aria-pressed={!!asset.favorite}
              data-card-favorite
              className="bg-popover/80 backdrop-blur"
              onClick={() => {
                const favorite = !asset.favorite
                setAsset({ ...asset, favorite })
                api.updateImages([asset.id], { favorite }).then(
                  () => undefined,
                  (e: unknown) => {
                    setAsset({ ...asset })
                    toast.error('Couldn’t change the favorite', { description: errorMessage(e) })
                  }
                )
              }}
            >
              <Star className={cn(asset.favorite && 'fill-current text-warning')} />
            </Button>
          </Tooltip>
        )}
        {asset?.media !== 'video' && (
          <Action
            label="Copy image"
            icon={<Copy />}
            onClick={() => run(api.copyImage(item.assetId!), 'Image copied')}
          />
        )}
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
            {sessionId && !drawn && (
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
                {!converted && (
                  <DropdownMenuItem onSelect={() => setAction('regenerate')}>
                    <RefreshCw /> Regenerate…
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => setAction('background')}>
                  <Eraser /> Remove background…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => toComposer('reference')}>
                  <ImagePlus /> Use as reference
                </DropdownMenuItem>
                <DropdownMenuSeparator />
              </>
            )}
            {sessionId && svg && (
              <DropdownMenuItem onSelect={changeDrawing} data-card-change-drawing>
                <Pencil /> Change this drawing…
              </DropdownMenuItem>
            )}
            {sessionId && asset && svg && (
              <DropdownMenuItem
                disabled={noAnimate}
                onSelect={() => {
                  animateInComposer(sessionId, { sourceId: asset.id, name: asset.name })
                  toast('In the composer: say how it should move')
                  document.querySelector<HTMLTextAreaElement>('[data-composer] textarea')?.focus()
                }}
                data-card-animate
              >
                <Sparkles /> Animate…
              </DropdownMenuItem>
            )}
            {sessionId && asset && svg && noAnimate && (
              <p className="max-w-64 px-2 pb-1.5 text-2xs text-muted-foreground" data-animate-hint>
                {ANIMATE_WHILE_DRAWING}
              </p>
            )}
            {!phone && svg && (
              <DropdownMenuItem onSelect={() => setCode(true)} data-card-code>
                <Code /> View code
              </DropdownMenuItem>
            )}
            {!phone && asset && (
              <DropdownMenuItem onSelect={() => setPrinting(true)} data-card-print>
                <Printer /> Save for print…
              </DropdownMenuItem>
            )}
            {!phone && asset && (
              <DropdownMenuItem onSelect={() => setConverting(true)} data-card-convert>
                <Film /> Convert… (on this PC, free)
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => setSentOpen(true)} disabled={!asset} data-card-sent>
              <FileSearch /> What was sent
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setLineage(true)}>
              <GitBranch /> Versions (lineage)
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                // The phone shows its own Gallery tab (not the PC's gallery).
                if (phone) return showInPhoneGallery(item.assetId!)
                revealImage(item.assetId!, asset?.source === 'upload' ? 'upload' : undefined)
                useApp.getState().set({ view: 'gallery' })
              }}
            >
              <Images /> Show in gallery
            </DropdownMenuItem>
            {!phone && (
              <DropdownMenuItem onSelect={() => setCollect(true)}>
                <Library /> Add to collection…
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => setTagging(true)} disabled={!asset} data-card-tags>
              <Tags /> Tags…
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setRenaming(true)} disabled={!asset}>
              <PencilLine /> Rename…
            </DropdownMenuItem>
            {prompt && (
              <DropdownMenuItem onSelect={() => run(api.copyText(prompt), 'Prompt copied')}>
                <MessageSquareQuote /> Copy prompt
              </DropdownMenuItem>
            )}
            {/* Only a file in the library folder (1.10.0, round 1 of the review). */}
            {!phone && asset && inLibrary(asset) && (
              <DropdownMenuItem onSelect={() => run(api.showImageInFolder(item.assetId!))}>
                <FolderOpen /> Show in folder
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => run(api.saveImageCopy(item.assetId!))}>
              <Download /> {phone ? 'Save to phone…' : 'Save a copy…'}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <figcaption className="mt-1 flex flex-wrap items-center gap-x-2 text-2xs text-muted-foreground">
        <span data-image-made>
          {converted && asset ? convertedLabel(asset) : modelLabel(catalog, item.model)}
        </span>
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
        {item.gifTool &&
          (asset?.format === 'svg' ? (
            <span
              data-gif-tool
              title="The SVG author you picked, and what it costs, go with the Image API"
            >
              Made with the app’s image tool: SVGs use the Images API
            </span>
          ) : (
            <span
              data-gif-tool
              title="OpenAI documents animated GIFs only through the Image API, not the chat’s built-in image tool"
            >
              Made with the app’s image tool: GIFs use the Images API
            </span>
          ))}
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
      {printing && item.assetId && (
        <PrintSaveDialog ids={[item.assetId]} onClose={() => setPrinting(false)} />
      )}
      {converting && item.assetId && (
        <ConvertPanel ids={[item.assetId]} open onOpenChange={setConverting} />
      )}
      {asset && action && sessionId && (
        <ImageActionDialog
          sessionId={sessionId}
          asset={asset}
          kind={action}
          open
          onOpenChange={(o) => !o && setAction(null)}
        />
      )}
      {sentOpen && asset && (
        <Dialog open onOpenChange={(o) => !o && setSentOpen(false)}>
          <DialogContent className="max-w-xl" aria-label="What was sent">
            <DialogHeader title="What was sent" description={asset.name} />
            <div className="max-h-[70vh] overflow-auto px-5 pb-4">
              <WhatWasSent asset={asset} readOnly={phone} onReused={() => setSentOpen(false)} />
            </div>
          </DialogContent>
        </Dialog>
      )}
      {lineage && (
        <LineageDialog assetId={item.assetId} open onOpenChange={(o) => !o && setLineage(false)} />
      )}
      {renaming && asset && (
        <RenameImageDialog
          id={asset.id}
          name={asset.name}
          onClose={(renamed) => {
            setRenaming(false)
            if (renamed) setReload((n) => n + 1)
          }}
        />
      )}
      {collect && (
        <AddToCollectionDialog
          assetId={item.assetId}
          open
          onOpenChange={(o) => !o && setCollect(false)}
        />
      )}
      {tagging && (
        <TagsDialog
          assetId={item.assetId}
          open
          onOpenChange={(o) => !o && setTagging(false)}
          onSaved={() => setReload((n) => n + 1)}
        />
      )}
    </figure>
  )
}
