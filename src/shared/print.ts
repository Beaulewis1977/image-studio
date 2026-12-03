// Print sizes (Phase 14c): a document size in mm or inches at a PPI, and the
// image size a model makes for it. Everything is integer maths: lengths are
// whole thousandths of the unit (69 mm = 69,000; 2.72 in = 2,720), parsed from
// text without floating point, and pixels are rounded in integers, so 69 mm at
// 600 PPI is exactly 1630 px. A print size never reaches the prompt: it only
// sets the size sent, and the image keeps a copy of it (removing a print size
// never changes images already made).

import type { CustomSizeRules } from './providers/types'

export type PrintUnit = 'mm' | 'in'

export interface PrintSize {
  id: string
  name: string
  unit: PrintUnit
  /** The whole document (with any bleed), in thousandths of the unit. */
  width: number
  height: number
  ppi: number
  /** Bleed on each side, safe-area inset from the trim line, corner radius (thousandths; guides only). */
  bleed?: number
  safeInset?: number
  corner?: number
}

export const PRINT_LIMITS = {
  ppi: { min: 72, max: 2400 },
  /** The longest length, in thousandths (2,000 mm, or 2,000 in). */
  length: 2_000_000,
  name: 80,
  sizes: 100
} as const

/** "69", "2.72", "0,125" → thousandths (69,000; 2,720; 125), or null. */
export function parseLength(text: string): number | null {
  const m = /^\s*(\d{1,7})(?:[.,](\d{1,3}))?\s*$/.exec(text)
  if (!m) return null
  const v = Number(m[1]) * 1000 + Number((m[2] ?? '').padEnd(3, '0'))
  return v <= PRINT_LIMITS.length ? v : null
}

/** 69,000 → "69"; 2,720 → "2.72". */
export function formatLength(thousandths: number): string {
  const whole = Math.floor(thousandths / 1000)
  const frac = String(thousandths % 1000)
    .padStart(3, '0')
    .replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : String(whole)
}

/** A length in pixels at a PPI, rounded half up, in integers. */
export function toPixels(thousandths: number, unit: PrintUnit, ppi: number): number {
  // mm: µm × ppi / 25,400; inches: thousandths × ppi / 1,000.
  const per = unit === 'mm' ? 25_400 : 1_000
  return Math.floor((2 * thousandths * ppi + per) / (2 * per))
}

/** The document's pixels (what Save for print writes). */
export function printPixels(p: Pick<PrintSize, 'unit' | 'width' | 'height' | 'ppi'>): {
  width: number
  height: number
} {
  return { width: toPixels(p.width, p.unit, p.ppi), height: toPixels(p.height, p.unit, p.ppi) }
}

/** "69 × 94 mm" / "2.72 × 3.7 in". */
export function describePrint(p: Pick<PrintSize, 'unit' | 'width' | 'height'>): string {
  return `${formatLength(p.width)} × ${formatLength(p.height)} ${p.unit}`
}

/** What's wrong with a print size, or null. */
export function printProblem(p: PrintSize): string | null {
  if (!p.name.trim()) return 'Give it a name.'
  if (p.name.length > PRINT_LIMITS.name) return 'The name is too long.'
  if (p.unit !== 'mm' && p.unit !== 'in') return 'Pick mm or inches.'
  for (const v of [p.width, p.height])
    if (!Number.isInteger(v) || v <= 0 || v > PRINT_LIMITS.length)
      return 'Enter the width and height.'
  if (!Number.isInteger(p.ppi) || p.ppi < PRINT_LIMITS.ppi.min || p.ppi > PRINT_LIMITS.ppi.max)
    return `PPI must be ${PRINT_LIMITS.ppi.min}–${PRINT_LIMITS.ppi.max}.`
  const half = Math.min(p.width, p.height) / 2
  for (const v of [p.bleed, p.safeInset, p.corner])
    if (v !== undefined && (!Number.isInteger(v) || v < 0 || v >= half))
      return 'Bleed, safe area and corners must fit inside the document.'
  if ((p.bleed ?? 0) + (p.safeInset ?? 0) >= half) return 'The safe area doesn’t fit.'
  return null
}

export interface PrintRequest {
  /** The document's pixels. */
  target: { width: number; height: number }
  /** The size to ask the model for (the same shape, covering the target when it can). */
  width: number
  height: number
  /** How Save for print gets there: trims a little, makes it smaller, or enlarges it. */
  fit: 'trim' | 'reduce' | 'enlarge'
  /** For "enlarge": target width / width, to two decimals (shown: "×1.45"). */
  factor?: number
}

const ceilDiv = (a: number, b: number): number => Math.floor((a + b - 1) / b)

function allowed(w: number, h: number, r: CustomSizeRules): boolean {
  return (
    w % r.multipleOf === 0 &&
    h % r.multipleOf === 0 &&
    Math.max(w, h) <= r.maxEdge &&
    Math.max(w, h) <= r.maxAspect * Math.min(w, h) &&
    w * h >= r.minPixels &&
    w * h <= r.maxPixels
  )
}

/**
 * The size to ask for: the smallest one the model allows that covers the
 * target with the same shape (the height follows the width, rounded up to the
 * model's step); when the target is too big, the largest one that fits (Save
 * for print enlarges it). Null when the shape can't be made at all.
 */
export function printRequest(
  target: { width: number; height: number },
  rules: CustomSizeRules
): PrintRequest | null {
  const { width: tw, height: th } = target
  const m = rules.multipleOf
  if (tw < 1 || th < 1 || Math.max(tw, th) > rules.maxAspect * Math.min(tw, th)) return null
  const heightFor = (w: number): number => ceilDiv(w * th, tw * m) * m
  const start = ceilDiv(tw, m) * m
  for (let w = start; w <= rules.maxEdge; w += m) {
    const h = heightFor(w)
    if (allowed(w, h, rules))
      return { target, width: w, height: h, fit: w === start ? 'trim' : 'reduce' }
  }
  for (let w = start - m; w >= m; w -= m) {
    const h = heightFor(w)
    if (allowed(w, h, rules))
      return {
        target,
        width: w,
        height: h,
        fit: 'enlarge',
        factor: Math.round((tw * 100) / w) / 100
      }
  }
  return null
}

/** The size picker's line: "1630 × 2220 px · 69 × 94 mm · 600 PPI → makes 1632 × 2224". */
export function describeRequest(p: PrintSize, r: PrintRequest): string {
  const base = `${r.target.width} × ${r.target.height} px · ${describePrint(p)} · ${p.ppi} PPI`
  if (r.fit === 'enlarge')
    return `${base} → makes ${r.width} × ${r.height}; Save for print enlarges it ×${r.factor} (no new detail).`
  if (r.fit === 'reduce')
    return `${base} → makes ${r.width} × ${r.height} (the smallest size this model makes); Save for print reduces it.`
  return `${base} → makes ${r.width} × ${r.height}`
}

/** The guides' insets in the document's pixels. */
export function guidePixels(p: PrintSize): { bleed: number; safe: number; corner: number } {
  const px = (v?: number): number => (v ? toPixels(v, p.unit, p.ppi) : 0)
  return { bleed: px(p.bleed), safe: px(p.safeInset), corner: px(p.corner) }
}

/** Added only with Settings → Library & files → Add starter print sizes (names not in use). */
export const STARTER_PRINT_SIZES: Omit<PrintSize, 'id'>[] = [
  {
    name: 'Trading card 63×88 mm + 3 mm bleed',
    unit: 'mm',
    width: 69_000,
    height: 94_000,
    ppi: 600,
    bleed: 3_000,
    safeInset: 3_000,
    corner: 3_500
  },
  { name: 'Sticker 3×3 in', unit: 'in', width: 3_000, height: 3_000, ppi: 300 },
  { name: 'Photo 4×6 in', unit: 'in', width: 4_000, height: 6_000, ppi: 300 },
  { name: 'Print 8×10 in', unit: 'in', width: 8_000, height: 10_000, ppi: 300 },
  { name: 'Shirt 12×16 in', unit: 'in', width: 12_000, height: 16_000, ppi: 300 },
  { name: 'A4', unit: 'mm', width: 210_000, height: 297_000, ppi: 300 }
]

/** Formats a print size can't be used with (no pixels to print, or frames). */
export const NO_PRINT_FORMATS = ['gif', 'svg']

/** The request for a print size with a model's custom-size rules (null: it can't be made). */
export function requestFor(p: PrintSize, rules: CustomSizeRules | undefined): PrintRequest | null {
  return rules ? printRequest(printPixels(p), rules) : null
}

/**
 * A print size still applies only while the size and format are the ones it
 * set (pick another size, model or format and it no longer does).
 */
export function printFits(
  p: PrintSize | undefined,
  image: { size: string; format: string },
  rules: CustomSizeRules | undefined
): p is PrintSize {
  if (!p || NO_PRINT_FORMATS.includes(image.format)) return false
  const r = requestFor(p, rules)
  return !!r && `${r.width}x${r.height}` === image.size
}

/** Cut more than this (each way) and it's another shape (Save for print asks first). */
export const cutsMuch = (cut: number, target: number): boolean => cut > Math.max(2, target / 100)

/** Round half up, in integers. */
const roundDiv = (a: number, b: number): number => Math.floor((2 * a + b) / (2 * b))

export interface PrintFit {
  how: 'exact' | 'trim' | 'resize'
  /** For "resize": the size it's scaled to first (even, covering the target). */
  scaled: { width: number; height: number }
  /** Pixels cut off (both edges together) after any scaling. */
  cut: { x: number; y: number }
  /** It cuts more than a little: another shape. */
  crop: boolean
  /** The part of the image that's kept, in the image's own pixels. */
  rect: { x: number; y: number; width: number; height: number }
}

/**
 * How Save for print gets from an image `from` (its stored pixels) to the
 * print's `to`: as it is, a few pixels trimmed evenly (a PNG only), or scaled
 * evenly to cover it and the centre kept. The print guides draw the same `rect`.
 */
export function printFit(
  from: { width: number; height: number },
  to: { width: number; height: number },
  png: boolean
): PrintFit {
  const { width: w, height: h } = from
  const centre = (sw: number, sh: number) => {
    const sx = w / sw
    const sy = h / sh
    return {
      x: Math.floor((sw - to.width) / 2) * sx,
      y: Math.floor((sh - to.height) / 2) * sy,
      width: to.width * sx,
      height: to.height * sy
    }
  }
  if (png && w === to.width && h === to.height)
    return { how: 'exact', scaled: from, cut: { x: 0, y: 0 }, crop: false, rect: centre(w, h) }
  const trim =
    png &&
    w >= to.width &&
    h >= to.height &&
    !cutsMuch(w - to.width, to.width) &&
    !cutsMuch(h - to.height, to.height)
  if (trim)
    return {
      how: 'trim',
      scaled: from,
      cut: { x: w - to.width, y: h - to.height },
      crop: false,
      rect: centre(w, h)
    }
  // Scale evenly to cover: the width that makes the height (which follows) at least the target's.
  const sw = to.width * h >= to.height * w ? to.width : Math.ceil((to.height * w) / h)
  const sh = roundDiv(sw * h, w)
  const cut = { x: sw - to.width, y: sh - to.height }
  return {
    how: 'resize',
    scaled: { width: sw, height: sh },
    cut,
    crop: cutsMuch(cut.x, to.width) || cutsMuch(cut.y, to.height),
    rect: centre(sw, sh)
  }
}

/**
 * The print guides for an image `w` × `h` (on screen only, never in the file):
 * an SVG the image's size with the document (the part Save for print keeps,
 * from `printFit`), the trim line (bleed inside it), the safe area and the
 * rounded corners.
 */
export function guidesSvg(p: PrintSize, w: number, h: number, png = true): string {
  const t = printPixels(p)
  const g = guidePixels(p)
  const r0 = printFit({ width: w, height: h }, t, png).rect
  const sx = r0.width / t.width
  const sy = r0.height / t.height
  const rect = (inset: number, r: number, color: string, dash: string, name: string): string =>
    `<rect data-guide="${name}" x="${r0.x + inset * sx}" y="${r0.y + inset * sy}" width="${Math.max(0, (t.width - 2 * inset) * sx)}" height="${Math.max(0, (t.height - 2 * inset) * sy)}" rx="${r * sx}" fill="none" stroke="${color}" stroke-width="${Math.max(1, w / 500)}" stroke-dasharray="${dash}" vector-effect="non-scaling-stroke"/>`
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    rect(0, 0, '#888888', '2 2', 'document'),
    g.bleed ? rect(g.bleed, g.corner, '#e11d48', '6 3', 'trim') : '',
    !g.bleed && g.corner ? rect(0, g.corner, '#e11d48', '6 3', 'trim') : '',
    g.safe ? rect(g.bleed + g.safe, 0, '#2563eb', '3 3', 'safe') : '',
    '</svg>'
  ].join('')
}

export const PRINT_LIST_FULL = 'The list is full: remove a size first'

/**
 * Undo after removing a print size: only that one comes back, into the list
 * as it is now (another id or name if it's taken meanwhile); never the old
 * list. A full list (100) refuses it: nothing changes.
 */
export function restoreSize(
  now: readonly PrintSize[],
  removed: PrintSize,
  newId: () => string
): PrintSize[] {
  if (now.length >= PRINT_LIMITS.sizes) throw new Error(PRINT_LIST_FULL)
  const names = new Set(now.map((p) => p.name.toLowerCase()))
  let name = removed.name
  for (let n = 2; names.has(name.toLowerCase()); n++)
    name = `${removed.name.slice(0, PRINT_LIMITS.name - 6)} (${n})`
  const id = now.some((p) => p.id === removed.id) ? newId() : removed.id
  return [...now, { ...removed, id, name }]
}
