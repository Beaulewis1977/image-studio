// The gallery grid's keyboard and selection rules (Phase 4), as pure
// functions: where a key moves the focus, how many columns fit, how a click
// or a key changes the selection, what a tile says to a screen reader, and
// the date filter's ranges. No React or DOM here.

import { formatRelative } from '@shared/format'
import { ORIGIN_LABEL, type GalleryCard } from '@shared/gallery'
import { imageUrl } from './image-url'

export interface GridMetrics {
  /** Items in the grid. */
  count: number
  /** Columns per row. */
  cols: number
  /** Whole rows visible at once (PageUp / PageDown). */
  pageRows: number
}

/** How many tiles of `size` fit in `width` with `gap` between them (at least 1). */
export function columnsFor(width: number, size: number, gap: number): number {
  if (width <= 0 || size <= 0) return 1
  return Math.max(1, Math.floor((width + gap) / (size + gap)))
}

/**
 * Where the focus goes for a key (null: the key isn't a move). Arrows move by
 * one; Home / End go to the row's start or end (with Ctrl: the first or last
 * item); PageUp / PageDown move by a screenful of rows.
 */
export function moveFocus(index: number, key: string, m: GridMetrics, ctrl = false): number | null {
  if (m.count === 0) return null
  const last = m.count - 1
  const i = Math.min(Math.max(index, 0), last)
  const row = Math.floor(i / m.cols)
  switch (key) {
    case 'ArrowRight':
      return Math.min(i + 1, last)
    case 'ArrowLeft':
      return Math.max(i - 1, 0)
    case 'ArrowDown':
      return i + m.cols <= last ? i + m.cols : i
    case 'ArrowUp':
      return i - m.cols >= 0 ? i - m.cols : i
    case 'Home':
      return ctrl ? 0 : row * m.cols
    case 'End':
      return ctrl ? last : Math.min(row * m.cols + m.cols - 1, last)
    case 'PageDown':
      return Math.min(i + m.cols * Math.max(1, m.pageRows), last)
    case 'PageUp':
      return Math.max(i - m.cols * Math.max(1, m.pageRows), 0)
    default:
      return null
  }
}

/** The ids from `a` to `b` (either order), in grid order. */
export function rangeIds(ids: readonly string[], a: string, b: string): string[] {
  const i = ids.indexOf(a)
  const j = ids.indexOf(b)
  if (i < 0 || j < 0) return j >= 0 ? [b] : []
  const [lo, hi] = i <= j ? [i, j] : [j, i]
  return ids.slice(lo, hi + 1)
}

export interface Selection {
  selected: ReadonlySet<string>
  /** Where a Shift range starts. */
  anchor: string | null
}

/**
 * A click on a tile: alone, it selects just that one; with Ctrl it's added or
 * taken off; with Shift the range from the anchor is selected (with Ctrl as
 * well: added to what's selected).
 */
export function clickSelect(
  s: Selection,
  ids: readonly string[],
  id: string,
  mods: { ctrl?: boolean; shift?: boolean }
): Selection {
  if (mods.shift && s.anchor) {
    const range = rangeIds(ids, s.anchor, id)
    const base = mods.ctrl ? new Set(s.selected) : new Set<string>()
    for (const x of range) base.add(x)
    return { selected: base, anchor: s.anchor }
  }
  if (mods.ctrl) {
    const next = new Set(s.selected)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return { selected: next, anchor: id }
  }
  // A plain click on the only selected image deselects it (as Ctrl+click would).
  if (s.selected.size === 1 && s.selected.has(id)) return { selected: new Set(), anchor: id }
  return { selected: new Set([id]), anchor: id }
}

/** Space: the focused tile joins or leaves the selection. */
export function toggleSelect(s: Selection, id: string): Selection {
  const next = new Set(s.selected)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return { selected: next, anchor: id }
}

/** Shift+arrow: the range from the anchor to the new focus is the selection. */
export function extendSelect(s: Selection, ids: readonly string[], to: string): Selection {
  const anchor = s.anchor ?? to
  return { selected: new Set(rangeIds(ids, anchor, to)), anchor }
}

/** Only ids still in the grid stay selected (after a search or filter change). */
export function keepVisible(s: Selection, ids: readonly string[]): Selection {
  const shown = new Set(ids)
  const selected = new Set([...s.selected].filter((x) => shown.has(x)))
  if (selected.size === s.selected.size) return s
  return { selected, anchor: s.anchor && shown.has(s.anchor) ? s.anchor : null }
}

/** What a screen reader says for a tile. */
export function tileLabel(c: GalleryCard, selected: boolean): string {
  const parts = [c.name || 'Untitled']
  if (c.width && c.height) parts.push(`${c.width}×${c.height}`)
  if (c.origin !== 'generated') parts.push(ORIGIN_LABEL[c.origin])
  if (c.media === 'video') parts.push('video')
  else if (c.media === 'audio') parts.push('audio file')
  else if (c.media === 'document') parts.push('attached file')
  else if (c.animated) parts.push('animated')
  if (c.favorite) parts.push('favorite')
  if (c.rating) parts.push(`${c.rating} ${c.rating === 1 ? 'star' : 'stars'}`)
  if (c.file === 'missing') parts.push('file missing')
  if (c.file === 'offline') parts.push('drive not connected')
  parts.push(formatRelative(c.createdAt))
  if (selected) parts.push('selected')
  return parts.join(', ')
}

export const cellId = (id: string): string => `gallery-cell-${id}`

/** The tile's picture: the cached thumbnail (the image itself for formats with none). */
export function thumbSrc(c: GalleryCard, px: number): string {
  // An animated SVG has a still one (1.14.0); any other is drawn sharp at any size.
  if (c.format === 'svg' && !c.animated) return imageUrl(c.id)
  const size = px > 280 ? 512 : 256
  return imageUrl(c.id, size === 512 ? 'thumb-512' : 'thumb-256', c.version)
}

const DAY = 86_400_000

/** The date choices (start of today in local time, then whole days back). */
export function dateRange(choice: string, now = new Date()): { from?: number; to?: number } {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  if (choice === 'today') return { from: today }
  if (choice === '7d') return { from: today - 6 * DAY }
  if (choice === '30d') return { from: today - 29 * DAY }
  if (choice === 'year') return { from: new Date(now.getFullYear(), 0, 1).getTime() }
  return {}
}

/**
 * Chromium keeps every thumbnail the window has drawn (its resource cache) until
 * the window closes: about 0.1 MB per image scrolled past, so 5,000 images grew
 * the window by ~450 MB. `release` (webFrame.clearCache) lets go of the ones no
 * longer on screen. Called once scrolling has stopped for `idleMs` after at
 * least `minPx` of scrolling, and when the grid goes away. Returns the cleanup.
 */
export function releaseWhenIdle(
  el: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> & { scrollTop: number },
  release: () => void,
  { idleMs = 1500, minPx = 2000 }: { idleMs?: number; minPx?: number } = {}
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  // How far it has scrolled since the last release (there and back counts twice).
  let last = el.scrollTop
  let moved = 0
  const onScroll = (): void => {
    moved += Math.abs(el.scrollTop - last)
    last = el.scrollTop
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      if (moved < minPx) return
      moved = 0
      release()
    }, idleMs)
  }
  el.addEventListener('scroll', onScroll, { passive: true })
  return () => {
    el.removeEventListener('scroll', onScroll)
    if (timer) clearTimeout(timer)
    release()
  }
}
