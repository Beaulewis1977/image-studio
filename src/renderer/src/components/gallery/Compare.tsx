// Compare (Phase 4): two to four images side by side, zoomed and panned
// together (wheel, drag, double-click to fit), or for two a swipe view with a
// divider you drag (or move with the arrow keys). Under each, what differs:
// the model, size, quality, prompt and date, marked where they're not the same.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Columns2, SplitSquareHorizontal } from 'lucide-react'
import { Dialog as D } from 'radix-ui'
import type { Asset } from '@shared/entities'
import { formatRelative } from '@shared/format'
import { isLargeImage } from '@shared/edits'
import { api } from '@/lib/api'
import { assetUrl } from '@/lib/attachments'
import { imageUrl } from '@/lib/image-url'
import { isMoving, unchecked } from '@/lib/playback'
import { modelLabel, useCatalog } from '@/lib/models'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Segmented } from '@/components/ui/segmented'
import { Slider } from '@/components/ui/slider'

interface Row {
  label: string
  values: string[]
}

function compareRows(list: Asset[], model: (a: Asset) => string): Row[] {
  const opt = (a: Asset, k: string): string => {
    const v = a.options?.[k]
    return v === undefined || v === null ? '—' : String(v)
  }
  return [
    { label: 'Model', values: list.map(model) },
    {
      label: 'Size',
      values: list.map((a) =>
        a.width && a.height
          ? `${a.width}×${a.height}${isLargeImage(a) ? ' (shown smaller here: open it on its own to see it full size)' : ''}`
          : '—'
      )
    },
    { label: 'Quality', values: list.map((a) => opt(a, 'quality')) },
    { label: 'Prompt', values: list.map((a) => a.revisedPrompt ?? a.prompt ?? '—') },
    { label: 'Created', values: list.map((a) => formatRelative(a.createdAt)) }
  ]
}

export function CompareDialog({ ids, onClose }: { ids: string[]; onClose: () => void }) {
  const catalog = useCatalog()
  const [list, setList] = useState<Asset[]>([])
  const [mode, setMode] = useState<'side' | 'swipe'>('side')
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [split, setSplit] = useState(50)
  const drag = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    let live = true
    void Promise.all(ids.map((id) => api.getAsset(id))).then((all) => {
      if (live) setList(all.filter((a): a is Asset => !!a))
    })
    return () => {
      live = false
    }
  }, [ids])

  const rows = useMemo(
    () => compareRows(list, (a) => (a.imageRef ? modelLabel(catalog, a.imageRef) : '—')),
    [list, catalog]
  )
  const view = {
    onWheel: (e: React.WheelEvent) =>
      setZoom((z) => Math.min(8, Math.max(0.25, z * (e.deltaY < 0 ? 1.15 : 1 / 1.15)))),
    onPointerDown: (e: React.PointerEvent) => {
      drag.current = { x: e.clientX - pan.x, y: e.clientY - pan.y }
      ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (drag.current) setPan({ x: e.clientX - drag.current.x, y: e.clientY - drag.current.y })
    },
    onPointerUp: () => {
      drag.current = null
    },
    onDoubleClick: () => {
      setZoom(1)
      setPan({ x: 0, y: 0 })
    }
  }
  const reduceMotion =
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  // An SVG that moves (or may) shows its still with "reduce motion" on: there's no Pause here.
  const stillSvg = (a: Asset): boolean =>
    unchecked(a) || (reduceMotion && a.format === 'svg' && isMoving(a))
  const style = {
    transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) scale(${zoom})`
  }
  const img = (a: Asset, extra?: string) =>
    a.media === 'video' ? (
      // A video version (MP4, WebM): played, muted and looping, with its own
      // controls. With "reduce motion" on it waits for Play.
      <video
        src={assetUrl(a.id)}
        aria-label={a.name}
        muted
        loop
        playsInline
        controls
        autoPlay={!reduceMotion}
        preload="metadata"
        poster={imageUrl(a.id, 'thumb-512')}
        className={cn('absolute top-1/2 left-1/2 max-h-full max-w-full select-none', extra)}
        style={style}
        data-compare-video
      />
    ) : (
      <img
        // A large image (1.10.0): its smaller on-screen preview (several at
        // full size together took over 2 GB of the window, measured), laid
        // out as its full file would be: over 40 MP, that always fills the
        // pane (fitted, its shape kept), so the preview fills it the same way
        // and lines up with the other images, side by side and in Swipe (the
        // real-data check found it drawn at the preview's own 512 px).
        src={isLargeImage(a) || stillSvg(a) ? imageUrl(a.id, 'thumb-512') : assetUrl(a.id)}
        alt={a.name}
        draggable={false}
        className={cn(
          'absolute top-1/2 left-1/2 select-none',
          isLargeImage(a) ? 'h-full w-full object-contain' : 'max-h-full max-w-full',
          extra
        )}
        style={style}
        {...(isLargeImage(a) ? { 'data-compare-preview': true } : {})}
      />
    )

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="flex h-[92vh] w-[94vw] max-w-none flex-col p-0"
        aria-describedby={undefined}
      >
        <D.Title className="sr-only">Compare {list.length} images</D.Title>
        <div className="flex items-center gap-3 border-b border-border px-4 py-2.5 pr-12">
          <span className="text-[14px] font-semibold">Compare</span>
          {list.length === 2 && (
            <Segmented
              ariaLabel="Compare view"
              value={mode}
              onChange={setMode}
              options={[
                { value: 'side', label: <Columns2 className="size-3.5" />, title: 'Side by side' },
                {
                  value: 'swipe',
                  label: <SplitSquareHorizontal className="size-3.5" />,
                  title: 'Swipe'
                }
              ]}
            />
          )}
          <span className="text-2xs text-muted-foreground">
            Wheel to zoom, drag to move (all together), double-click to fit ·{' '}
            {Math.round(zoom * 100)}%
          </span>
        </div>
        {mode === 'swipe' && list.length === 2 ? (
          <div className="flex min-h-0 flex-1 flex-col">
            <div
              className="checkerboard relative min-h-0 flex-1 cursor-grab overflow-hidden"
              {...view}
              data-compare-swipe
            >
              {img(list[1])}
              <div
                className="absolute inset-0 overflow-hidden"
                style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
              >
                {img(list[0])}
              </div>
              <div
                className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-primary"
                style={{ left: `${split}%` }}
              />
            </div>
            <div className="flex items-center gap-3 px-4 py-2 text-[12px]">
              <span className="truncate">{list[0].name}</span>
              <Slider
                className="flex-1"
                aria-label="Divider"
                min={0}
                max={100}
                value={[split]}
                onValueChange={([v]) => setSplit(v ?? 50)}
              />
              <span className="truncate">{list[1].name}</span>
            </div>
          </div>
        ) : (
          <div
            className="grid min-h-0 flex-1 gap-px bg-border"
            style={{ gridTemplateColumns: `repeat(${Math.max(1, list.length)}, minmax(0, 1fr))` }}
            data-compare-side
          >
            {list.map((a) => (
              <div
                key={a.id}
                className="checkerboard relative min-h-0 cursor-grab overflow-hidden bg-background"
                {...view}
              >
                {img(a)}
              </div>
            ))}
          </div>
        )}
        <div
          className="grid gap-x-4 border-t border-border px-4 py-2.5 text-[12px]"
          style={{
            gridTemplateColumns: `90px repeat(${Math.max(1, list.length)}, minmax(0, 1fr))`
          }}
          data-compare-facts
        >
          <div />
          {list.map((a) => (
            <div key={a.id} className="truncate font-medium">
              {a.name}
            </div>
          ))}
          {rows.map((r) => {
            const differ = new Set(r.values).size > 1
            return (
              <div
                key={r.label}
                className="contents"
                data-compare-row={r.label}
                data-differ={differ || undefined}
              >
                <div className="text-muted-foreground">{r.label}</div>
                {r.values.map((v, i) => (
                  <div
                    key={i}
                    className={cn('truncate', differ && 'font-medium text-primary')}
                    title={v}
                  >
                    {v}
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
