// The full-size viewer (Phase 3; moved here from ImageCard.tsx in Phase 4 so
// the gallery uses it too): zoom with the wheel or the buttons, drag to pan,
// double-click to fit, and the image's versions beside it when it has any.

import { useEffect, useRef, useState } from 'react'
import { Columns2, FileText, Film, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
import { Dialog as D } from 'radix-ui'
import type { Asset } from '@shared/entities'
import type { LineageTree as Tree } from '@shared/edits'
import { api } from '@/lib/api'
import { assetUrl } from '@/lib/attachments'
import { imageUrl } from '@/lib/image-url'
import { AnimatedMedia, PlayToggle } from '../media/AnimatedMedia'
import { isMoving, usePlayback } from '@/lib/playback'
import { Button } from '../ui/button'
import { Dialog, DialogContent } from '../ui/dialog'
import { LineageTree } from './LineageTree'
import { ConvertPanel } from '../media/ConvertPanel'
import { onPhone } from '@/lib/platform'
import { CompareDialog } from '../gallery/Compare'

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
          className="checkerboard relative min-h-0 min-w-0 flex-1 cursor-grab overflow-hidden active:cursor-grabbing"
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
function ViewerMedia({ asset, style }: { asset: Asset; style: React.CSSProperties }) {
  const playback = usePlayback()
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
  if (!isMoving(asset))
    return (
      <img
        src={assetUrl(asset.id)}
        alt={asset.prompt ?? asset.name}
        draggable={false}
        className={className}
        style={style}
      />
    )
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
