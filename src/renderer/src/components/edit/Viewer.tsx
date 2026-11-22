// The full-size viewer (Phase 3; moved here from ImageCard.tsx in Phase 4 so
// the gallery uses it too): zoom with the wheel or the buttons, drag to pan,
// double-click to fit, and the image's versions beside it when it has any.

import { useEffect, useRef, useState } from 'react'
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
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
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const drag = useRef<{ x: number; y: number } | null>(null)
  // Its versions, when it has any: pick one to see it here.
  const [tree, setTree] = useState<Tree | null>(null)
  const [shown, setShown] = useState(first.id)
  const playback = usePlayback()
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
          {shown === first.id && isMoving(first) ? (
            <AnimatedMedia
              playback={playback}
              src={assetUrl(asset.id)}
              still={imageUrl(asset.id, 'thumb-512')}
              video={first.media === 'video'}
              alt={first.prompt ?? first.name}
              draggable={false}
              className="absolute top-1/2 left-1/2 max-h-full max-w-full select-none"
              style={{
                transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) scale(${zoom})`
              }}
            />
          ) : (
            <img
              src={assetUrl(asset.id)}
              alt={first.prompt ?? first.name}
              draggable={false}
              className="absolute top-1/2 left-1/2 max-h-full max-w-full select-none"
              style={{
                transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) scale(${zoom})`
              }}
            />
          )}
          {shown === first.id && isMoving(first) && (
            <PlayToggle playback={playback} className="top-3 bottom-auto left-3" />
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
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
