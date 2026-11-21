// The mask / markup editor's paint engine: pure TypeScript (no DOM, no
// React), so it's unit-tested in Node and reused by the phone app later
// (Phase 6: the same engine with touch input).
//
// A layer is the image's own size, one RGBA pixel per image pixel:
//  - mask: painted pixels are "change here". Exported as the API wants it:
//    transparent (alpha 0) where painted, opaque elsewhere (the docs' own
//    example mask is transparent exactly where the image changes);
//  - markup: your drawing in colour on transparency, exported as it is.
// Every change is an operation (a brush or eraser stroke, a rectangle or
// ellipse, invert, clear), kept for undo / redo: undo replays from the last
// checkpoint, so long sessions stay fast without keeping a copy per step.

export type Tool = 'brush' | 'eraser'
export type Shape = 'rect' | 'ellipse'
export type Rgba = [number, number, number, number]

export type Op =
  | { kind: 'stroke'; tool: Tool; size: number; color: Rgba; points: [number, number][] }
  | {
      kind: 'shape'
      shape: Shape
      erase: boolean
      color: Rgba
      x: number
      y: number
      w: number
      h: number
    }
  | { kind: 'invert'; color: Rgba }
  | { kind: 'clear' }

export interface Dirty {
  x: number
  y: number
  w: number
  h: number
}

/** How a mask's painted area is shown while editing (and what "painted" means for invert). */
export const MASK_PAINT: Rgba = [239, 68, 68, 255]

const CHECKPOINT_EVERY = 12
const MAX_CHECKPOINTS = 4

export class PaintLayer {
  readonly data: Uint8ClampedArray
  private base: Uint8ClampedArray | null = null
  private ops: Op[] = []
  private undone: Op[] = []
  /** Copies of the layer after ops[0..n) (n is the key). */
  private checkpoints = new Map<number, Uint8ClampedArray>()
  private live: Op | null = null
  private listeners = new Set<(d: Dirty | null) => void>()

  constructor(
    readonly width: number,
    readonly height: number
  ) {
    if (!(width > 0 && height > 0)) throw new Error('A layer needs a size.')
    this.data = new Uint8ClampedArray(width * height * 4)
  }

  /** Something changed (`null`: everything). */
  onChange(fn: (d: Dirty | null) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private changed(d: Dirty | null): void {
    for (const l of this.listeners) l(d)
  }

  /** Start from an existing layer (not undoable): RGBA, the layer's size. */
  load(rgba: Uint8ClampedArray): void {
    if (rgba.length !== this.data.length) throw new Error('The layer is a different size.')
    this.base = new Uint8ClampedArray(rgba)
    this.data.set(rgba)
    this.ops = []
    this.undone = []
    this.checkpoints.clear()
    this.changed(null)
  }

  /** A mask loaded from its exported form (transparent = painted). */
  loadMask(exported: Uint8ClampedArray): void {
    const rgba = new Uint8ClampedArray(this.data.length)
    for (let i = 0; i < exported.length; i += 4) if (exported[i + 3] < 128) rgba.set(MASK_PAINT, i)
    this.load(rgba)
  }

  get canUndo(): boolean {
    return this.ops.length > 0
  }
  get canRedo(): boolean {
    return this.undone.length > 0
  }
  get changes(): number {
    return this.ops.length
  }

  // ─── Strokes (pointer or touch) ─────────────────────────────────────

  beginStroke(tool: Tool, size: number, color: Rgba, x: number, y: number): void {
    this.live = { kind: 'stroke', tool, size: Math.max(1, size), color, points: [[x, y]] }
    this.changed(this.stamp(this.live, x, y))
  }

  strokeTo(x: number, y: number): void {
    const op = this.live
    if (!op || op.kind !== 'stroke') return
    const [px, py] = op.points[op.points.length - 1]
    op.points.push([x, y])
    this.changed(this.segment(op, px, py, x, y))
  }

  endStroke(): void {
    const op = this.live
    this.live = null
    if (op) this.commit(op, false)
  }

  /** Drop the stroke under way (a second finger came down: it's a pinch, not paint). */
  cancelStroke(): void {
    if (!this.live) return
    this.live = null
    this.rebuild()
  }

  // ─── Other operations ───────────────────────────────────────────────

  shape(
    shape: Shape,
    x: number,
    y: number,
    w: number,
    h: number,
    color: Rgba,
    erase = false
  ): void {
    const r = this.norm(x, y, w, h)
    if (!r.w || !r.h) return
    this.commit({ kind: 'shape', shape, erase, color, ...r })
  }

  invert(color: Rgba): void {
    this.commit({ kind: 'invert', color })
  }

  clear(): void {
    this.commit({ kind: 'clear' })
  }

  undo(): void {
    const op = this.ops.pop()
    if (!op) return
    this.undone.push(op)
    this.rebuild()
  }

  redo(): void {
    const op = this.undone.pop()
    if (!op) return
    this.commit(op, true, true)
  }

  // ─── Reading it ─────────────────────────────────────────────────────

  /** Share of pixels painted (alpha > 0), 0–1. */
  coverage(): number {
    let n = 0
    for (let i = 3; i < this.data.length; i += 4) if (this.data[i] > 0) n++
    return n / (this.width * this.height)
  }

  /** The mask as the API wants it: transparent where painted, opaque black elsewhere. */
  exportMask(): Uint8ClampedArray {
    const out = new Uint8ClampedArray(this.data.length)
    for (let i = 0; i < this.data.length; i += 4) out[i + 3] = this.data[i + 3] > 0 ? 0 : 255
    return out
  }

  /** The markup layer: your drawing, transparent elsewhere. */
  exportMarkup(): Uint8ClampedArray {
    return new Uint8ClampedArray(this.data)
  }

  // ─── Inside ─────────────────────────────────────────────────────────

  private norm(x: number, y: number, w: number, h: number): Dirty {
    const x0 = Math.max(0, Math.floor(Math.min(x, x + w)))
    const y0 = Math.max(0, Math.floor(Math.min(y, y + h)))
    const x1 = Math.min(this.width, Math.ceil(Math.max(x, x + w)))
    const y1 = Math.min(this.height, Math.ceil(Math.max(y, y + h)))
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) }
  }

  private put(i: number, color: Rgba, erase: boolean): void {
    if (erase) this.data.fill(0, i, i + 4)
    else this.data.set(color, i)
  }

  /** A round dab at (cx, cy). */
  private stamp(op: Extract<Op, { kind: 'stroke' }>, cx: number, cy: number): Dirty {
    const r = op.size / 2
    const box = this.norm(cx - r, cy - r, op.size, op.size)
    const r2 = r * r
    for (let y = box.y; y < box.y + box.h; y++) {
      const dy = y + 0.5 - cy
      for (let x = box.x; x < box.x + box.w; x++) {
        const dx = x + 0.5 - cx
        if (dx * dx + dy * dy <= r2)
          this.put((y * this.width + x) * 4, op.color, op.tool === 'eraser')
      }
    }
    return box
  }

  /** Dabs along a line, close enough to look continuous. */
  private segment(
    op: Extract<Op, { kind: 'stroke' }>,
    x0: number,
    y0: number,
    x1: number,
    y1: number
  ): Dirty {
    const dist = Math.hypot(x1 - x0, y1 - y0)
    const step = Math.max(0.5, op.size / 4)
    const n = Math.max(1, Math.ceil(dist / step))
    for (let i = 1; i <= n; i++) this.stamp(op, x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n)
    const r = op.size / 2
    return this.norm(
      Math.min(x0, x1) - r,
      Math.min(y0, y1) - r,
      Math.abs(x1 - x0) + op.size,
      Math.abs(y1 - y0) + op.size
    )
  }

  private run(op: Op): void {
    if (op.kind === 'stroke') {
      const [first, ...rest] = op.points
      this.stamp(op, first[0], first[1])
      let [px, py] = first
      for (const [x, y] of rest) {
        this.segment(op, px, py, x, y)
        px = x
        py = y
      }
    } else if (op.kind === 'shape') {
      const cx = op.x + op.w / 2
      const cy = op.y + op.h / 2
      const rx = op.w / 2
      const ry = op.h / 2
      for (let y = op.y; y < op.y + op.h; y++)
        for (let x = op.x; x < op.x + op.w; x++) {
          if (op.shape === 'ellipse') {
            const dx = (x + 0.5 - cx) / rx
            const dy = (y + 0.5 - cy) / ry
            if (dx * dx + dy * dy > 1) continue
          }
          this.put((y * this.width + x) * 4, op.color, op.erase)
        }
    } else if (op.kind === 'invert') {
      for (let i = 0; i < this.data.length; i += 4)
        if (this.data[i + 3] > 0) this.data.fill(0, i, i + 4)
        else this.data.set(op.color, i)
    } else this.data.fill(0)
  }

  /** Add an operation (a stroke was already drawn live). */
  private commit(op: Op, draw = true, keepRedo = false): void {
    if (draw) this.run(op)
    this.ops.push(op)
    if (!keepRedo) this.undone = []
    if (this.ops.length % CHECKPOINT_EVERY === 0) {
      this.checkpoints.set(this.ops.length, new Uint8ClampedArray(this.data))
      while (this.checkpoints.size > MAX_CHECKPOINTS)
        this.checkpoints.delete(Math.min(...this.checkpoints.keys()))
    }
    this.changed(draw && op.kind === 'shape' ? { x: op.x, y: op.y, w: op.w, h: op.h } : null)
  }

  /** The layer after the ops kept: from the nearest checkpoint, or from the start. */
  private rebuild(): void {
    for (const k of [...this.checkpoints.keys()])
      if (k > this.ops.length) this.checkpoints.delete(k)
    const at = Math.max(0, ...[...this.checkpoints.keys()].filter((k) => k <= this.ops.length))
    const snap = at ? this.checkpoints.get(at)! : this.base
    if (snap) this.data.set(snap)
    else this.data.fill(0)
    for (let i = at; i < this.ops.length; i++) this.run(this.ops[i])
    this.changed(null)
  }
}
