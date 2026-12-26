// The full-size viewer (Phase 3; moved here from ImageCard.tsx in Phase 4 so
// the gallery uses it too): zoom with the wheel or the buttons, drag to pan,
// double-click to fit, and the image's versions beside it when it has any.
// Phase 14c: print guides (trim, bleed, safe area, corners) and background
// swatches for transparent images, on screen only (never in the file).

import { TooComplexLine } from '../media/SvgCode'
import { useEffect, useRef, useState } from 'react'
import { Columns2, FileText, Film, Frame, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
import { Dialog as D } from 'radix-ui'
import type { Asset } from '@shared/entities'
import type { LineageTree as Tree } from '@shared/edits'
import { api } from '@/lib/api'
import { assetUrl } from '@/lib/attachments'
import { imageUrl } from '@/lib/image-url'
import { AnimatedMedia, PlayToggle } from '../media/AnimatedMedia'
import { isMoving, unchecked, usePlayback } from '@/lib/playback'
import { Button } from '../ui/button'
import { Dialog, DialogContent } from '../ui/dialog'
import { LineageTree } from './LineageTree'
import { ConvertPanel } from '../media/ConvertPanel'
import { onPhone } from '@/lib/platform'
import { CompareDialog } from '../gallery/Compare'
import { useApp } from '@/lib/store'
import { guidesSvg } from '@shared/print'
import { isLargeImage, largeSize } from '@shared/edits'
import { LargeImageNote } from './LargeImage'

/** The stage's backgrounds behind transparent pixels. */
const BACKGROUNDS = [
  { id: 'checker', label: 'Checkerboard' },
  { id: '#ffffff', label: 'White' },
  { id: '#000000', label: 'Black' }
] as const

export function Viewer({
  asset: first,
  open,
  onOpenChange
}: {
  asset: Asset
  open: boolean
  onOpenChange: (o: boolean) => void
}) {
  const [zoom, setZoom] = useState(1)
  const [converting, setConverting] = useState(false)
  const [comparing, setComparing] = useState<string[] | null>(null)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number } | null>(null)
  // Its versions, when it has any: pick one to see it here.
  const [tree, setTree] = useState<Tree | null>(null)
  const [shown, setShown] = useState(first.id)
  // The version picked in the tree: its own record (a related GIF or video
  // plays with its own controls).
  const [picked, setPicked] = useState<Asset | null>(null)
  // Print guides (Phase 14c): from the image's print size, or one you pick.
  const [guides, setGuides] = useState(false)
  const [guideId, setGuideId] = useState<string>('')
  const [bg, setBg] = useState<string>('checker')
  const sizes = useApp((s) => s.settings.print.sizes)
  useEffect(() => {
    if (shown === first.id) return
    let live = true
    void api.getAsset(shown).then((a) => live && setPicked(a))
    return () => {
      live = false
    }
  }, [shown, first.id])
  useEffect(() => {
    let live = true
    void api.lineage(first.id).then((t) => live && setTree(t && t.count > 1 ? t : null))
    return () => {
      live = false
    }
  }, [first.id])
  // Compare (Phase 8): the version shown with the one the viewer opened on,
  // or (showing that one) with the version it came from.
  const other =
    shown !== first.id ? first.id : tree && tree.path.length > 1 ? tree.path.at(-2) : undefined
  const current: Asset =
    shown === first.id
      ? first
      : picked?.id === shown
        ? picked
        : { ...first, id: shown, animated: false, media: 'image' }
  const still = !isMoving(current) && (current.media ?? 'image') === 'image'
  const guidePrint = current.print ?? sizes.find((p) => p.id === guideId)
  const guideUrl =
    guides && still && guidePrint && current.width && current.height
      ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(guidesSvg(guidePrint, current.width, current.height, (current.mime ?? 'image/png') === 'image/png'))}`
      : null
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* A narrow screen (the phone): the versions are a short strip above the picture. */}
      <DialogContent
        className="flex h-[90vh] w-[96vw] max-w-none flex-col p-0 sm:w-[90vw] sm:flex-row"
        aria-describedby={undefined}
      >
        <D.Title className="sr-only">{first.name}</D.Title>
        {tree && (
          <aside
            className="max-h-[28%] w-full shrink-0 overflow-y-auto border-b border-border p-2 sm:max-h-none sm:w-[240px] sm:border-r sm:border-b-0"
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
          data-viewer-stage
          className={`${bg === 'checker' ? 'checkerboard ' : ''}relative min-h-0 min-w-0 flex-1 cursor-grab overflow-hidden active:cursor-grabbing`}
          style={bg === 'checker' ? undefined : { background: bg }}
          data-viewer-bg={bg}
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
          <ViewerMedia
            key={current.id}
            asset={current}
            style={{
              transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) scale(${zoom})`
            }}
          />
          {guideUrl && (
            <img
              src={guideUrl}
              alt=""
              aria-hidden
              draggable={false}
              data-print-guides
              className="pointer-events-none absolute top-1/2 left-1/2 max-h-full max-w-full select-none"
              style={{
                transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) scale(${zoom})`
              }}
            />
          )}
          {still && (
            <div className="absolute top-3 left-3 flex items-center gap-1 rounded-lg border border-border bg-popover p-1 shadow">
              {BACKGROUNDS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  aria-label={`Background: ${b.label}`}
                  aria-pressed={bg === b.id}
                  onClick={() => setBg(b.id)}
                  className={`size-5 rounded border ${bg === b.id ? 'border-primary ring-1 ring-primary' : 'border-border'} ${b.id === 'checker' ? 'checkerboard' : ''}`}
                  style={b.id === 'checker' ? undefined : { background: b.id }}
                />
              ))}
              <input
                type="color"
                aria-label="Background: a colour you pick"
                value={bg.startsWith('#') ? bg : '#808080'}
                onChange={(e) => setBg(e.target.value)}
                className="size-5 cursor-pointer rounded border border-border bg-transparent p-0"
              />
              <Button
                size="icon-xs"
                variant={guides ? 'secondary' : 'ghost'}
                aria-label="Print guides"
                aria-pressed={guides}
                title="Print guides: trim, bleed, safe area and corners (on screen only)"
                onClick={() => setGuides((g) => !g)}
              >
                <Frame />
              </Button>
              {guides && !current.print && (
                <select
                  aria-label="Print size for the guides"
                  value={guideId}
                  onChange={(e) => setGuideId(e.target.value)}
                  className="h-6 rounded border border-border bg-popover px-1 text-2xs"
                >
                  <option value="">
                    {sizes.length ? 'Pick a print size' : 'No print sizes yet'}
                  </option>
                  {sizes.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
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
            {tree && (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Compare"
                title={
                  other
                    ? 'Compare side by side'
                    : 'Pick another version to compare it with this one'
                }
                disabled={!other}
                onClick={() => other && setComparing([other, shown])}
                data-viewer-compare
              >
                <Columns2 />
              </Button>
            )}
            {!onPhone() && (
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label="Convert / Edit… (on this PC, free)"
                title="Convert / Edit… (on this PC, free)"
                onClick={() => setConverting(true)}
                data-viewer-convert
              >
                <Film />
              </Button>
            )}
          </div>
          {converting && <ConvertPanel ids={[current.id]} open onOpenChange={setConverting} />}
          {comparing && <CompareDialog ids={comparing} onClose={() => setComparing(null)} />}
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** The picture: an animation or video plays (with its own Pause / Play); a still is an image. */
function ViewerMedia({ asset: given, style }: { asset: Asset; style: React.CSSProperties }) {
  // An SVG not checked yet: its record read again once its still picture has loaded.
  const [checked, setChecked] = useState<Asset | null>(null)
  const asset = checked?.id === given.id ? checked : given
  const playback = usePlayback()
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(0)
  const className = 'absolute top-1/2 left-1/2 max-h-full max-w-full select-none'
  // An audio file you added (Phase 9b): a player, no picture.
  if (asset.media === 'audio')
    return (
      <audio
        src={assetUrl(asset.id)}
        controls
        preload="metadata"
        aria-label={asset.name}
        className="absolute top-1/2 left-1/2 w-[min(480px,90%)] -translate-x-1/2 -translate-y-1/2"
      />
    )
  // A file you attached to discuss (Phase 11): never shown in the app.
  if (asset.media === 'document')
    return (
      <div className="absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2 text-muted-foreground">
        <FileText className="size-10" />
        <span className="text-[13px]">{asset.originalName ?? asset.name}</span>
      </div>
    )
  if (!isMoving(asset)) {
    const large = isLargeImage(asset)
    // A still the window couldn't show: why, and other ways to see it.
    if (failed)
      return (
        <LargeImageNote
          asset={asset}
          text={(show) =>
            `This image couldn’t be shown here${asset.width && asset.height ? ` (${largeSize(asset)})` : ''}. It’s kept as it is.${show ? ' Use Show in folder to open it in another app.' : ''}`
          }
          className="absolute top-1/2 left-1/2 w-[min(520px,90%)] -translate-x-1/2 -translate-y-1/2 justify-center text-center"
        />
      )
    // A large image on the phone (1.10.0): its smaller on-screen preview.
    if (large && onPhone())
      return (
        <>
          <img
            src={imageUrl(asset.id, 'thumb-512')}
            alt={asset.prompt ?? asset.name}
            draggable={false}
            className={className}
            style={style}
            data-shown-smaller
          />
          {/* Above the zoom bar (right-3 bottom-3, one row about 34 px tall), never
              under it: the real-data check found it covering the note's end. */}
          <LargeImageNote
            asset={asset}
            text={`Shown smaller on the phone (${largeSize(asset)}). Save it to the phone to see it full size.`}
            className="absolute right-3 bottom-14 left-3 justify-center rounded-lg bg-popover/90 p-2"
          />
        </>
      )
    return (
      <>
        <img
          src={unchecked(asset) ? imageUrl(asset.id, 'thumb-512') : assetUrl(asset.id)}
          alt={asset.prompt ?? asset.name}
          draggable={false}
          className={className}
          style={style}
          onError={() => setFailed(true)}
          onLoad={() => {
            setLoaded((n) => n + 1)
            if (unchecked(asset))
              void api.getAsset(asset.id).then(
                (r) => setChecked(r),
                () => undefined
              )
          }}
        />
        {/* Above the zoom bar, like the phone's note. */}
        <div className="absolute right-3 bottom-14 left-3 flex justify-center">
          <TooComplexLine asset={asset} loaded={loaded} />
        </div>
      </>
    )
  }
  return (
    <>
      <AnimatedMedia
        playback={playback}
        src={assetUrl(asset.id)}
        still={imageUrl(asset.id, 'thumb-512')}
        video={asset.media === 'video'}
        alt={asset.prompt ?? asset.name}
        draggable={false}
        className={className}
        style={style}
      />
      <PlayToggle playback={playback} className="top-3 bottom-auto left-3" />
    </>
  )
}
