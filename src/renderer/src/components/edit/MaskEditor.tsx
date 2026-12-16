// The mask and markup editor (Phase 3). Paint where the image may change (a
// mask), or draw on it to show what to change (markup). Brush and eraser
// with an adjustable size, rectangles and ellipses you can place with the
// keyboard alone, invert, clear, undo / redo, zoom and pan, and a preview of
// exactly what will change. The layer is the image's own size (as shown, its
// EXIF orientation applied) and is checked again when it's saved.
//
// Shortcuts: B brush · E eraser · R rectangle · O ellipse · [ ] size ·
// I invert · P preview · Ctrl+Z undo · Ctrl+Shift+Z / Ctrl+Y redo ·
// + − zoom · 0 fit · Space-drag or middle-drag pan · with a shape: arrows move,
// Shift+arrows resize, Enter adds (Alt+Enter erases).
//
// Painting is Pointer Events only (mouse, pen, touch), so the phone app can
// use it as it is (Phase 6).

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  Brush,
  Circle,
  Eraser,
  Eye,
  FlipHorizontal2,
  Maximize,
  Redo2,
  Square,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut
} from 'lucide-react'
import { Dialog as D } from 'radix-ui'
import { api, errorMessage } from '@/lib/api'
import { MASK_PAINT, PaintLayer, type Rgba, type Shape } from '@shared/mask/engine'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Slider } from '../ui/slider'
import { Tooltip } from '../ui/tooltip'
import type { Asset } from '@shared/entities'
import { isLargeImage, largeSize } from '@shared/edits'
import { LargeImageNote } from './LargeImage'

type Tool = 'brush' | 'eraser' | Shape

const MARKUP_COLORS: { label: string; rgba: Rgba }[] = [
  { label: 'Red', rgba: [239, 68, 68, 255] },
  { label: 'Yellow', rgba: [250, 204, 21, 255] },
  { label: 'Green', rgba: [34, 197, 94, 255] },
  { label: 'Blue', rgba: [59, 130, 246, 255] }
]

interface View {
  zoom: number
  x: number
  y: number
}

async function bitmapOf(bytes: Uint8Array, type = 'image/png'): Promise<ImageBitmap> {
  return createImageBitmap(new Blob([bytes as BlobPart], { type }), {
    imageOrientation: 'from-image'
  })
}

async function pngOf(rgba: Uint8ClampedArray, w: number, h: number): Promise<Uint8Array> {
  const c = new OffscreenCanvas(w, h)
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0)
  const blob = await c.convertToBlob({ type: 'image/png' })
  return new Uint8Array(await blob.arrayBuffer())
}

function ToolButton({
  t,
  current,
  label,
  keys,
  icon,
  onPick
}: {
  t: Tool
  current: Tool
  label: string
  keys: string
  icon: React.ReactNode
  onPick: (t: Tool) => void
}) {
  return (
    <Tooltip content={`${label} (${keys})`}>
      <Button
        size="icon-sm"
        variant={current === t ? 'primary' : 'ghost'}
        aria-pressed={current === t}
        aria-label={label}
        onClick={() => onPick(t)}
        data-tool={t}
      >
        {icon}
      </Button>
    </Tooltip>
  )
}

export function MaskEditor({
  open,
  assetId,
  kind,
  layerId,
  name,
  onClose,
  onSaved
}: {
  open: boolean
  /** The image the layer is for (its bytes are loaded from the app). */
  assetId: string
  kind: 'mask' | 'markup'
  /** An existing layer to change. */
  layerId?: string
  name: string
  onClose: () => void
  onSaved: (layerId: string) => void
}) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [image, setImage] = useState<ImageBitmap | null>(null)
  const [layer, setLayer] = useState<PaintLayer | null>(null)
  const overlay = useRef<{ canvas: OffscreenCanvas; data: ImageData } | null>(null)
  const [tool, setTool] = useState<Tool>('brush')
  const [size, setSize] = useState(48)
  const [color, setColor] = useState<Rgba>(MARKUP_COLORS[0].rgba)
  const [preview, setPreview] = useState(false)
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 })
  const [box, setBox] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const [, setTick] = useState(0)
  const [wrap, setWrap] = useState({ w: 0, h: 0 })
  const [coverage, setCoverage] = useState(0)
  const [saving, setSaving] = useState(false)
  const [askDiscard, setAskDiscard] = useState(false)
  /** A large image (1.10.0): never decoded here, refused with what to do instead. */
  const [large, setLarge] = useState<Asset | null>(null)
  const tooLarge = large?.id === assetId ? large : null
  const space = useRef(false)
  const drag = useRef<null | {
    mode: 'paint' | 'pan' | 'box' | 'pinch'
    sx: number
    sy: number
    v: View
    ix: number
    iy: number
    /** Pinch: the fingers' distance at the start. */
    dist?: number
  }>(null)
  /** Fingers on the canvas (touch): one paints, two pinch to zoom and pan. */
  const touches = useRef(new Map<number, { x: number; y: number }>())
  const pinchOf = (): { dist: number; x: number; y: number } | null => {
    const [a, b] = [...touches.current.values()]
    if (!a || !b) return null
    return { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  }
  const paint = kind === 'mask' ? MASK_PAINT : color
  // The latest onClose (the parent's may change every render: the image isn't reloaded for that).
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])

  // Load the image (and the layer being changed).
  useEffect(() => {
    if (!open) return
    let live = true
    void (async () => {
      try {
        // Its size first: a large image is painted at full size here, about
        // 1 GB of layers in the window, so it isn't opened at all.
        const a = await api.getAsset(assetId).catch(() => null)
        if (!live) return
        if (a?.width && a.height && isLargeImage(a)) {
          setLarge(a)
          return
        }
        const bmp = await bitmapOf(await api.imageBytes(assetId))
        const l = new PaintLayer(bmp.width, bmp.height)
        if (layerId) {
          const lb = await bitmapOf(await api.imageBytes(layerId))
          const c = new OffscreenCanvas(bmp.width, bmp.height)
          const g = c.getContext('2d')!
          g.drawImage(lb, 0, 0, bmp.width, bmp.height)
          lb.close()
          const d = g.getImageData(0, 0, bmp.width, bmp.height).data
          if (kind === 'mask') l.loadMask(d)
          else l.load(d)
        }
        if (!live) return bmp.close()
        const oc = new OffscreenCanvas(bmp.width, bmp.height)
        overlay.current = { canvas: oc, data: new ImageData(bmp.width, bmp.height) }
        setImage(bmp)
        setLayer(l)
        setSize(Math.max(8, Math.round(Math.max(bmp.width, bmp.height) / 24)))
      } catch (e) {
        toast.error('The image couldn’t be opened', { description: errorMessage(e) })
        closeRef.current()
      }
    })()
    return () => {
      live = false
    }
  }, [open, assetId, layerId, kind])

  useEffect(
    () => () => {
      image?.close()
    },
    [image]
  )

  // The layer → the overlay (as it's shown: a tinted mask, or the preview).
  const refresh = useCallback(
    (d: { x: number; y: number; w: number; h: number } | null) => {
      const o = overlay.current
      if (!layer || !o) return
      const r = d ?? { x: 0, y: 0, w: layer.width, h: layer.height }
      const src = layer.data
      const out = o.data.data
      for (let y = r.y; y < r.y + r.h; y++)
        for (let x = r.x; x < r.x + r.w; x++) {
          const i = (y * layer.width + x) * 4
          const painted = src[i + 3] > 0
          if (kind === 'markup') out.set(src.subarray(i, i + 4), i)
          else if (preview) out.set(painted ? [0, 0, 0, 0] : [10, 10, 14, 165], i)
          else
            out.set(painted ? [MASK_PAINT[0], MASK_PAINT[1], MASK_PAINT[2], 120] : [0, 0, 0, 0], i)
        }
      o.canvas.getContext('2d')!.putImageData(o.data, 0, 0, r.x, r.y, r.w, r.h)
      setTick((t) => t + 1)
    },
    [layer, kind, preview]
  )
  useEffect(() => {
    if (!layer) return
    refresh(null)
    let pendingCov = 0
    const off = layer.onChange((d) => {
      refresh(d)
      window.clearTimeout(pendingCov)
      pendingCov = window.setTimeout(() => setCoverage(layer.coverage()), 120)
    })
    pendingCov = window.setTimeout(() => setCoverage(layer.coverage()), 0)
    return () => {
      off()
      window.clearTimeout(pendingCov)
    }
  }, [layer, refresh])

  // Fit the image in the view.
  const fitScale =
    image && wrap.w && wrap.h ? Math.min(wrap.w / image.width, wrap.h / image.height) * 0.94 : 1
  const scale = fitScale * view.zoom
  const origin = (): { ox: number; oy: number } => ({
    ox: (wrap.w - (image?.width ?? 0) * scale) / 2 + view.x,
    oy: (wrap.h - (image?.height ?? 0) * scale) / 2 + view.y
  })

  // Draw.
  useEffect(() => {
    const c = canvasRef.current
    const w = wrapRef.current
    if (!c || !w || !image) return
    const dpr = window.devicePixelRatio || 1
    if (c.width !== Math.round(w.clientWidth * dpr)) c.width = Math.round(w.clientWidth * dpr)
    if (c.height !== Math.round(w.clientHeight * dpr)) c.height = Math.round(w.clientHeight * dpr)
    const g = c.getContext('2d')!
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.clearRect(0, 0, w.clientWidth, w.clientHeight)
    const { ox, oy } = origin()
    g.imageSmoothingEnabled = scale < 1
    g.drawImage(image, ox, oy, image.width * scale, image.height * scale)
    if (overlay.current)
      g.drawImage(overlay.current.canvas, ox, oy, image.width * scale, image.height * scale)
    if (box) {
      g.save()
      g.setLineDash([6, 4])
      g.strokeStyle = '#fff'
      g.lineWidth = 1.5
      g.shadowColor = 'rgba(0,0,0,.6)'
      g.shadowBlur = 2
      const bx = ox + box.x * scale
      const by = oy + box.y * scale
      if (tool === 'ellipse') {
        g.beginPath()
        g.ellipse(
          bx + (box.w * scale) / 2,
          by + (box.h * scale) / 2,
          (box.w * scale) / 2,
          (box.h * scale) / 2,
          0,
          0,
          Math.PI * 2
        )
        g.stroke()
      } else g.strokeRect(bx, by, box.w * scale, box.h * scale)
      g.restore()
    }
    if (cursor && (tool === 'brush' || tool === 'eraser')) {
      g.beginPath()
      g.arc(cursor.x, cursor.y, (size * scale) / 2, 0, Math.PI * 2)
      g.strokeStyle = tool === 'eraser' ? '#fff' : 'rgba(255,255,255,.9)'
      g.lineWidth = 1
      g.stroke()
      g.beginPath()
      g.arc(cursor.x, cursor.y, (size * scale) / 2 + 1, 0, Math.PI * 2)
      g.strokeStyle = 'rgba(0,0,0,.6)'
      g.stroke()
    }
  })

  // The view's size, from the element itself (it mounts with the dialog's portal).
  const observer = useRef<ResizeObserver | null>(null)
  const setWrapEl = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    wrapRef.current = el
    if (!el) return
    const ro = new ResizeObserver(() => setWrap({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    observer.current = ro
  }, [])

  const toImage = (cx: number, cy: number): { x: number; y: number } => {
    const r = canvasRef.current!.getBoundingClientRect()
    const { ox, oy } = origin()
    return { x: (cx - r.left - ox) / scale, y: (cy - r.top - oy) / scale }
  }

  const startBox = (): void => {
    if (!image) return
    setBox({
      x: Math.round(image.width * 0.375),
      y: Math.round(image.height * 0.375),
      w: Math.round(image.width / 4),
      h: Math.round(image.height / 4)
    })
  }
  const pickTool = (t: Tool): void => {
    setTool(t)
    if (t === 'rect' || t === 'ellipse') {
      if (!box) startBox()
      // The arrows and Enter place the shape from the drawing surface.
      canvasRef.current?.focus()
    } else setBox(null)
  }
  const applyBox = (erase: boolean): void => {
    if (!layer || !box) return
    layer.shape(tool === 'ellipse' ? 'ellipse' : 'rect', box.x, box.y, box.w, box.h, paint, erase)
    setTick((t) => t + 1)
  }
  const zoomBy = (f: number): void =>
    setView((v) => ({ ...v, zoom: Math.min(16, Math.max(0.25, v.zoom * f)) }))
  const dirty = !!layer && layer.changes > 0

  const save = async (): Promise<void> => {
    if (!layer) return
    setSaving(true)
    try {
      const rgba = kind === 'mask' ? layer.exportMask() : layer.exportMarkup()
      const saved = await api.saveLayer(kind, assetId, await pngOf(rgba, layer.width, layer.height))
      onSaved(saved.id)
    } catch (e) {
      toast.error(`The ${kind} wasn’t saved`, { description: errorMessage(e) })
    } finally {
      setSaving(false)
    }
  }

  const onKey = (e: React.KeyboardEvent): void => {
    if (!layer) return
    const k = e.key
    const mod = e.ctrlKey || e.metaKey
    if (e.target instanceof HTMLInputElement) return
    if (mod && k.toLowerCase() === 'z') {
      e.preventDefault()
      if (e.shiftKey) layer.redo()
      else layer.undo()
      setTick((t) => t + 1)
      return
    }
    if (mod && k.toLowerCase() === 'y') {
      e.preventDefault()
      layer.redo()
      setTick((t) => t + 1)
      return
    }
    if (mod) return
    // Shape keys belong to the drawing surface: Enter on Save or a toolbar button does what it says.
    if (box && e.target === canvasRef.current && (k.startsWith('Arrow') || k === 'Enter')) {
      e.preventDefault()
      const step =
        Math.max(1, Math.round(Math.max(layer.width, layer.height) / 100)) *
        (e.altKey && k !== 'Enter' ? 5 : 1)
      if (k === 'Enter') return applyBox(e.altKey)
      setBox((b) => {
        if (!b) return b
        const dx = k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0
        const dy = k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0
        return e.shiftKey
          ? { ...b, w: Math.max(1, b.w + dx), h: Math.max(1, b.h + dy) }
          : { ...b, x: b.x + dx, y: b.y + dy }
      })
      return
    }
    const map: Record<string, () => void> = {
      b: () => pickTool('brush'),
      e: () => pickTool('eraser'),
      r: () => pickTool('rect'),
      o: () => pickTool('ellipse'),
      '[': () => setSize((s) => Math.max(1, Math.round(s / 1.25))),
      ']': () => setSize((s) => Math.min(1000, Math.round(s * 1.25) + 1)),
      i: () => layer.invert(paint),
      p: () => kind === 'mask' && setPreview((p) => !p),
      '+': () => zoomBy(1.25),
      '=': () => zoomBy(1.25),
      '-': () => zoomBy(1 / 1.25),
      '0': () => setView({ zoom: 1, x: 0, y: 0 })
    }
    const fn = map[k.toLowerCase()]
    if (fn) {
      e.preventDefault()
      fn()
    }
  }

  if (tooLarge)
    return (
      <D.Root open={open} onOpenChange={(o) => !o && onClose()}>
        <D.Portal>
          <D.Overlay className="fixed inset-0 z-50 bg-black/70" />
          <D.Content
            className="fixed top-1/2 left-1/2 z-50 w-[min(92vw,480px)] -translate-x-1/2 -translate-y-1/2 space-y-3 rounded-xl border border-border bg-popover p-5 text-popover-foreground shadow-2xl outline-none"
            aria-describedby={undefined}
            data-mask-too-large
          >
            <D.Title className="text-[15px] font-semibold">
              {kind === 'mask' ? 'Can’t paint a mask on this image' : 'Can’t mark up this image'}
            </D.Title>
            <LargeImageNote
              asset={tooLarge}
              text={(show) =>
                `Masks and markup can be painted on images up to 40 megapixels; this one is ${largeSize(tooLarge)}. Make a smaller copy first (Convert → Resize), or ${show ? 'use Show in folder to work on it in another app' : 'work on it in another app'}.`
              }
            />
            <div className="flex justify-end">
              <Button onClick={onClose}>Close</Button>
            </div>
          </D.Content>
        </D.Portal>
      </D.Root>
    )

  return (
    <D.Root
      open={open}
      onOpenChange={(o) => !o && !saving && (dirty ? setAskDiscard(true) : onClose())}
    >
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/70" />
        <D.Content
          className="fixed inset-3 z-50 flex flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl outline-none"
          onKeyDown={onKey}
          onKeyDownCapture={(e) => {
            if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) {
              space.current = true
              e.preventDefault()
            }
          }}
          onKeyUp={(e) => {
            if (e.key === ' ') space.current = false
          }}
          onOpenAutoFocus={(e) => {
            // Start on the drawing surface (its keys work at once).
            e.preventDefault()
            canvasRef.current?.focus()
          }}
          onEscapeKeyDown={(e) => {
            if (box) {
              e.preventDefault()
              setBox(null)
              setTool('brush')
            } else if (dirty && !askDiscard) {
              e.preventDefault()
              setAskDiscard(true)
            }
          }}
          aria-describedby="mask-editor-help"
          data-mask-editor={kind}
          data-ready={layer ? 'true' : 'false'}
        >
          <div className="flex items-center gap-3 border-b border-border px-4 py-2.5">
            <D.Title className="text-[14px] font-semibold">
              {kind === 'mask' ? 'Paint where it may change' : 'Mark up what to change'}
              <span className="ml-2 font-normal text-muted-foreground">{name}</span>
            </D.Title>
            <D.Description id="mask-editor-help" className="sr-only">
              {kind === 'mask'
                ? 'Paint the area the edit may change. B brush, E eraser, R rectangle and O ellipse (arrow keys move, Shift and arrows resize, Enter adds), brackets change the size, I inverts, P previews, Control Z undoes.'
                : 'Draw circles, arrows or notes on the image to show what to change. B pen, E eraser, R rectangle, O ellipse, brackets change the size, Control Z undoes.'}
            </D.Description>
            <div
              role="toolbar"
              aria-label="Tools"
              className="ml-auto flex flex-wrap items-center gap-1"
            >
              <ToolButton
                current={tool}
                onPick={pickTool}
                t="brush"
                label={kind === 'mask' ? 'Brush' : 'Pen'}
                keys="B"
                icon={<Brush />}
              />
              <ToolButton
                current={tool}
                onPick={pickTool}
                t="eraser"
                label="Eraser"
                keys="E"
                icon={<Eraser />}
              />
              <ToolButton
                current={tool}
                onPick={pickTool}
                t="rect"
                label="Rectangle"
                keys="R"
                icon={<Square />}
              />
              <ToolButton
                current={tool}
                onPick={pickTool}
                t="ellipse"
                label="Ellipse"
                keys="O"
                icon={<Circle />}
              />
              <div className="mx-2 flex w-40 items-center gap-2">
                <Slider
                  aria-label="Brush size"
                  min={1}
                  max={Math.max(
                    64,
                    Math.round(Math.max(layer?.width ?? 512, layer?.height ?? 512) / 4)
                  )}
                  value={[size]}
                  onValueChange={([v]) => setSize(v)}
                />
                <span className="w-10 text-right text-2xs tabular-nums text-muted-foreground">
                  {size} px
                </span>
              </div>
              {kind === 'markup' &&
                MARKUP_COLORS.map((c) => (
                  <button
                    key={c.label}
                    type="button"
                    aria-label={`${c.label} pen`}
                    aria-pressed={color === c.rgba}
                    onClick={() => setColor(c.rgba)}
                    className={cn(
                      'size-5 rounded-full border-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                      color === c.rgba ? 'border-foreground' : 'border-transparent'
                    )}
                    style={{ background: `rgb(${c.rgba[0]} ${c.rgba[1]} ${c.rgba[2]})` }}
                  />
                ))}
              <Tooltip content="Undo (Ctrl+Z)">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Undo"
                  disabled={!layer?.canUndo}
                  onClick={() => {
                    layer?.undo()
                    setTick((t) => t + 1)
                  }}
                >
                  <Undo2 />
                </Button>
              </Tooltip>
              <Tooltip content="Redo (Ctrl+Shift+Z)">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Redo"
                  disabled={!layer?.canRedo}
                  onClick={() => {
                    layer?.redo()
                    setTick((t) => t + 1)
                  }}
                >
                  <Redo2 />
                </Button>
              </Tooltip>
              <Tooltip content="Invert (I)">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Invert"
                  onClick={() => layer?.invert(paint)}
                >
                  <FlipHorizontal2 />
                </Button>
              </Tooltip>
              <Tooltip content="Clear">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Clear"
                  onClick={() => layer?.clear()}
                >
                  <Trash2 />
                </Button>
              </Tooltip>
              {kind === 'mask' && (
                <Tooltip content="Preview what changes (P)">
                  <Button
                    size="icon-sm"
                    variant={preview ? 'primary' : 'ghost'}
                    aria-pressed={preview}
                    aria-label="Preview"
                    onClick={() => setPreview((p) => !p)}
                  >
                    <Eye />
                  </Button>
                </Tooltip>
              )}
              <Tooltip content="Zoom out (−)">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Zoom out"
                  onClick={() => zoomBy(1 / 1.25)}
                >
                  <ZoomOut />
                </Button>
              </Tooltip>
              <Tooltip content="Zoom in (+)">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Zoom in"
                  onClick={() => zoomBy(1.25)}
                >
                  <ZoomIn />
                </Button>
              </Tooltip>
              <Tooltip content="Fit (0)">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Fit"
                  onClick={() => setView({ zoom: 1, x: 0, y: 0 })}
                >
                  <Maximize />
                </Button>
              </Tooltip>
            </div>
          </div>
          <div ref={setWrapEl} className="checkerboard relative min-h-0 flex-1 overflow-hidden">
            <canvas
              ref={canvasRef}
              className={cn(
                'absolute inset-0 size-full touch-none outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                tool === 'brush' || tool === 'eraser' ? 'cursor-none' : 'cursor-crosshair'
              )}
              role="img"
              aria-label={`${name}, with your ${kind}`}
              data-mask-canvas
              tabIndex={0}
              data-changes={layer?.changes ?? 0}
              onWheel={(e) => zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1)}
              onPointerDown={(e) => {
                if (!layer) return
                try {
                  ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
                } catch {
                  // A pointer the browser no longer tracks: paint without capture.
                }
                if (e.pointerType === 'touch') {
                  touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
                  const pin = touches.current.size >= 2 ? pinchOf() : null
                  if (pin) {
                    // A second finger: not paint after all.
                    if (drag.current?.mode === 'paint') layer.cancelStroke()
                    setBox(null)
                    drag.current = {
                      mode: 'pinch',
                      sx: pin.x,
                      sy: pin.y,
                      v: view,
                      ix: 0,
                      iy: 0,
                      dist: pin.dist
                    }
                    return
                  }
                }
                const p = toImage(e.clientX, e.clientY)
                if (space.current || e.button === 1) {
                  drag.current = {
                    mode: 'pan',
                    sx: e.clientX,
                    sy: e.clientY,
                    v: view,
                    ix: p.x,
                    iy: p.y
                  }
                  return
                }
                if (e.button !== 0) return
                if (tool === 'rect' || tool === 'ellipse') {
                  drag.current = {
                    mode: 'box',
                    sx: e.clientX,
                    sy: e.clientY,
                    v: view,
                    ix: p.x,
                    iy: p.y
                  }
                  setBox({ x: Math.round(p.x), y: Math.round(p.y), w: 0, h: 0 })
                  return
                }
                drag.current = {
                  mode: 'paint',
                  sx: e.clientX,
                  sy: e.clientY,
                  v: view,
                  ix: p.x,
                  iy: p.y
                }
                layer.beginStroke(tool, size, paint, p.x, p.y)
              }}
              onPointerMove={(e) => {
                const r = canvasRef.current!.getBoundingClientRect()
                setCursor({ x: e.clientX - r.left, y: e.clientY - r.top })
                if (touches.current.has(e.pointerId))
                  touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
                const d = drag.current
                if (!d || !layer) return
                if (d.mode === 'pinch') {
                  const pin = pinchOf()
                  if (!pin) return
                  const zoom = Math.min(16, Math.max(0.25, d.v.zoom * (pin.dist / d.dist!)))
                  setView({ zoom, x: d.v.x + pin.x - d.sx, y: d.v.y + pin.y - d.sy })
                  return
                }
                if (d.mode === 'pan') {
                  setView({ ...d.v, x: d.v.x + e.clientX - d.sx, y: d.v.y + e.clientY - d.sy })
                  return
                }
                const p = toImage(e.clientX, e.clientY)
                if (d.mode === 'box') {
                  setBox({
                    x: Math.round(Math.min(d.ix, p.x)),
                    y: Math.round(Math.min(d.iy, p.y)),
                    w: Math.round(Math.abs(p.x - d.ix)),
                    h: Math.round(Math.abs(p.y - d.iy))
                  })
                  return
                }
                for (const ev of e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent]) {
                  const q = toImage(ev.clientX, ev.clientY)
                  layer.strokeTo(q.x, q.y)
                }
              }}
              onPointerCancel={(e) => {
                touches.current.delete(e.pointerId)
                if (drag.current?.mode === 'paint') layer?.cancelStroke()
                drag.current = null
              }}
              onPointerUp={(e) => {
                touches.current.delete(e.pointerId)
                const d = drag.current
                // A pinch ends when the fingers lift (no paint from the one left).
                if (d?.mode === 'pinch') {
                  if (!touches.current.size) drag.current = null
                  return
                }
                drag.current = null
                if (d?.mode === 'paint') layer?.endStroke()
                if (d?.mode === 'box' && box && box.w > 1 && box.h > 1) applyBox(tool === 'eraser')
              }}
              onPointerLeave={() => setCursor(null)}
            />
            {!image && (
              <div className="absolute inset-0 grid place-items-center text-[13px] text-muted-foreground">
                Opening the image…
              </div>
            )}
          </div>
          <div className="flex items-center gap-3 border-t border-border px-4 py-2.5">
            <p className="text-2xs text-muted-foreground" aria-live="polite" data-mask-coverage>
              {kind === 'mask'
                ? `Mask covers ${Math.round(coverage * 100)}% of the image. The edit follows it closely, but not always to the exact pixel.`
                : coverage > 0
                  ? 'Your markup guides the edit (it isn’t drawn into the result).'
                  : 'Draw on the image to show what to change.'}
              {box ? ' Shape: arrows move it, Shift+arrows resize, Enter adds it.' : ''}
            </p>
            <div className="ml-auto flex items-center gap-2">
              {askDiscard ? (
                <>
                  <span className="text-2xs">Discard your changes?</span>
                  <Button size="sm" variant="ghost" onClick={() => setAskDiscard(false)}>
                    Keep editing
                  </Button>
                  <Button size="sm" variant="destructive" onClick={onClose} data-discard>
                    Discard
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => (dirty ? setAskDiscard(true) : onClose())}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!layer || saving || coverage === 0}
                    onClick={() => void save()}
                    data-save-layer
                  >
                    {kind === 'mask' ? 'Use this mask' : 'Use this markup'}
                  </Button>
                </>
              )}
            </div>
          </div>
        </D.Content>
      </D.Portal>
    </D.Root>
  )
}
