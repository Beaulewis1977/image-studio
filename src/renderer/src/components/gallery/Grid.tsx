// The gallery grid (Phase 4): virtualized rows of tiles (or a list), sized by
// the slider. One focusable grid (role="grid", aria-activedescendant on the
// focused tile), so the keyboard works however many images there are:
//   arrows, Home / End (Ctrl: first / last), PageUp / PageDown move;
//   Space selects; Shift + a move extends the selection; Ctrl+A selects all;
//   Enter opens the detail panel; other keys go to `onKey`.
// Thumbnails load as tiles come into view (studio-asset://<id>/thumb-256).

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Check, CloudOff, FileText, ImageOff, Music, Play, Star } from 'lucide-react'
import { formatRelative, formatUsd } from '@shared/format'
import { ORIGIN_LABEL, type GalleryCard, type GallerySettings } from '@shared/gallery'
import { api } from '@/lib/api'
import { cn } from '@/lib/utils'
import {
  cellId,
  clickSelect,
  columnsFor,
  extendSelect,
  moveFocus,
  releaseWhenIdle,
  thumbSrc,
  tileLabel,
  toggleSelect,
  type Selection
} from '@/lib/gallery-grid'

const GAP = 12
const CAPTION = 26
const LIST_ROW = 56
const PAD = 24

export interface GridProps {
  cards: GalleryCard[]
  view: GallerySettings['view']
  size: number
  selection: Selection
  focusId: string | null
  onFocus: (id: string) => void
  onSelection: (s: Selection) => void
  /** Enter: open the detail panel on the focused image. */
  onEnter: (id: string) => void
  /** Double-click: the full-size viewer. */
  onOpen: (id: string) => void
  /** Keys the grid doesn't handle itself (favorite, rating, Delete…). True: handled. */
  onKey?: (e: KeyboardEvent<HTMLDivElement>, id: string | null) => boolean
  onContextMenu?: (e: MouseEvent, id: string) => void
  label: string
}

export function Grid(props: GridProps) {
  const { cards, view, size, selection, focusId } = props
  const scrollRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [height, setHeight] = useState(0)
  const [focused, setFocused] = useState(false)

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = (): void => {
      setWidth(Math.max(0, el.clientWidth - PAD * 2))
      setHeight(el.clientHeight)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Let go of thumbnails scrolled past (see releaseWhenIdle).
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    return releaseWhenIdle(el, () => api.releaseImageMemory?.())
  }, [])

  const list = view === 'list'
  const cols = list ? 1 : columnsFor(width, size, GAP)
  const cell = list ? width : Math.max(40, Math.floor((width - GAP * (cols - 1)) / cols))
  const rowH = list ? LIST_ROW : cell + CAPTION
  const rowGap = list ? 0 : GAP
  const rows = Math.ceil(cards.length / cols)
  const ids = useMemo(() => cards.map((c) => c.id), [cards])
  const indexOf = useMemo(() => new Map(ids.map((id, i) => [id, i])), [ids])

  // TanStack Virtual's hook can't be memoized by the React Compiler (it
  // skips this component, which is what we want); the lint note is expected.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowH + rowGap,
    overscan: 3,
    paddingStart: PAD / 2,
    paddingEnd: PAD
  })
  useEffect(() => virtualizer.measure(), [virtualizer, rowH, rowGap, cols])

  const px = cell * (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1)
  const pageRows = Math.max(1, Math.floor(height / (rowH + rowGap)))

  const focusIndex = focusId ? (indexOf.get(focusId) ?? -1) : -1
  const scrollTo = useCallback(
    (i: number) => virtualizer.scrollToIndex(Math.floor(i / cols), { align: 'auto' }),
    [virtualizer, cols]
  )

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const cur = focusIndex >= 0 ? focusIndex : 0
    const ctrl = e.ctrlKey || e.metaKey
    const to = moveFocus(cur, e.key, { count: cards.length, cols, pageRows }, ctrl)
    if (to !== null && !e.altKey) {
      e.preventDefault()
      // No tile had the focus yet: the first move lands on the first tile.
      const target = focusIndex < 0 ? 0 : to
      const id = ids[target]
      if (!id) return
      props.onFocus(id)
      if (e.shiftKey) props.onSelection(extendSelect(selection, ids, id))
      scrollTo(target)
      return
    }
    const id = focusIndex >= 0 ? ids[focusIndex] : null
    if (e.key === ' ' && id) {
      e.preventDefault()
      props.onSelection(toggleSelect(selection, id))
      return
    }
    if (e.key === 'Enter' && id) {
      e.preventDefault()
      props.onEnter(id)
      return
    }
    if (ctrl && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      props.onSelection({ selected: new Set(ids), anchor: id ?? ids[0] ?? null })
      return
    }
    if (props.onKey?.(e, id)) e.preventDefault()
  }

  // Keep the focused tile on screen when it changes from outside (the panel, the palette).
  useEffect(() => {
    if (focusIndex >= 0) scrollTo(focusIndex)
  }, [focusIndex, scrollTo])

  const items = virtualizer.getVirtualItems()
  const activeId = focusId && indexOf.has(focusId) ? cellId(focusId) : undefined

  return (
    <div
      ref={scrollRef}
      role="grid"
      aria-label={props.label}
      aria-multiselectable="true"
      aria-rowcount={rows}
      aria-colcount={cols}
      aria-activedescendant={activeId}
      tabIndex={0}
      data-nav-scroll="gallery"
      data-gallery-grid
      onKeyDown={onKeyDown}
      onFocus={() => {
        setFocused(true)
        if (!focusId && ids[0]) props.onFocus(ids[0])
      }}
      onBlur={() => setFocused(false)}
      className="relative min-h-0 flex-1 overflow-y-auto outline-none"
    >
      <div role="rowgroup" style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {items.map((r) => {
          const start = r.index * cols
          const rowCards = cards.slice(start, start + cols)
          return (
            <div
              key={r.key}
              role="row"
              aria-rowindex={r.index + 1}
              className="absolute right-0 left-0 flex"
              style={{
                transform: `translateY(${r.start}px)`,
                height: rowH,
                paddingLeft: PAD,
                paddingRight: PAD,
                gap: GAP
              }}
            >
              {rowCards.map((c, i) =>
                list ? (
                  <ListRow
                    key={c.id}
                    card={c}
                    col={i + 1}
                    selected={selection.selected.has(c.id)}
                    focused={focused && c.id === focusId}
                    current={c.id === focusId}
                    onPointer={(e) => onPointer(e, c.id)}
                    onOpen={props.onOpen}
                    onContextMenu={props.onContextMenu}
                  />
                ) : (
                  <Tile
                    key={c.id}
                    card={c}
                    col={i + 1}
                    cell={cell}
                    px={px}
                    fit={view === 'fit'}
                    selected={selection.selected.has(c.id)}
                    focused={focused && c.id === focusId}
                    current={c.id === focusId}
                    onPointer={(e) => onPointer(e, c.id)}
                    onOpen={props.onOpen}
                    onContextMenu={props.onContextMenu}
                  />
                )
              )}
            </div>
          )
        })}
      </div>
    </div>
  )

  function onPointer(e: MouseEvent, id: string): void {
    // Clicking a tile focuses the grid (not the tile: it's the grid that takes keys).
    scrollRef.current?.focus({ preventScroll: true })
    props.onFocus(id)
    // The second click of a double-click (which opens the image) leaves it selected.
    if (e.detail > 1 && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      props.onSelection({ selected: new Set([id]), anchor: id })
      return
    }
    props.onSelection(
      clickSelect(selection, ids, id, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })
    )
  }
}

interface CellProps {
  card: GalleryCard
  col: number
  selected: boolean
  /** The grid has the keyboard focus and this is the focused tile. */
  focused: boolean
  /** The focused tile (shown subtly when the grid itself isn't focused). */
  current: boolean
  onPointer: (e: MouseEvent) => void
  onOpen: (id: string) => void
  onContextMenu?: (e: MouseEvent, id: string) => void
}

function Badges({ card }: { card: GalleryCard }) {
  return (
    // Said in the tile's name instead (tileLabel): hidden from screen readers.
    <div className="pointer-events-none absolute right-1.5 bottom-1.5 flex gap-1" aria-hidden>
      {card.animated && (
        <Pill>{card.format === 'webp' ? 'WebP' : card.format === 'png' ? 'APNG' : 'GIF'}</Pill>
      )}
      {card.media === 'video' && (
        <Pill>
          <Play className="size-2.5" />
          {card.durationMs ? `${Math.round(card.durationMs / 1000)}s` : 'Video'}
        </Pill>
      )}
      {card.media === 'audio' && (
        <Pill>
          <Music className="size-2.5" />
          {card.durationMs ? `${Math.round(card.durationMs / 1000)}s` : 'Audio'}
        </Pill>
      )}
      {card.pending && <Pill title="Waiting for the library folder">Waiting</Pill>}
    </div>
  )
}

function Pill({ children, title }: { children: React.ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className="inline-flex items-center gap-0.5 rounded bg-black/60 px-1 py-px text-[10px] font-medium text-white"
    >
      {children}
    </span>
  )
}

/**
 * The <img>'s picture, set when it's mounted and taken off when it's
 * unmounted (see Thumb). The ref sets it itself, not React's `src` prop:
 * React 19's StrictMode (`npm run dev`) mounts every ref twice, and a `src`
 * prop taken off by the first unmount was never put back (every tile broken).
 */
function srcWhileMounted(src: string): (el: HTMLImageElement | null) => (() => void) | void {
  return (el) => {
    if (!el) return
    if (el.getAttribute('src') !== src) el.setAttribute('src', src)
    return () => el.removeAttribute('src')
  }
}

function Thumb({ card, px, fit }: { card: GalleryCard; px: number; fit: boolean }) {
  const [failed, setFailed] = useState(false)
  const src = thumbSrc(card, px)
  const ref = useMemo(() => srcWhileMounted(src), [src])
  // An audio file you added (Phase 9b): no picture, a note icon.
  if (card.media === 'audio' && card.file === 'ok')
    return (
      <div className="flex size-full flex-col items-center justify-center gap-1 text-muted-foreground">
        <Music className="size-6" />
        <span className="text-[11px]">Audio file</span>
      </div>
    )
  // A file you attached to discuss (Phase 11): never shown, a file icon.
  if (card.media === 'document' && card.file === 'ok')
    return (
      <div className="flex size-full flex-col items-center justify-center gap-1 text-muted-foreground">
        <FileText className="size-6" />
        <span className="text-[11px]">{card.format === 'pdf' ? 'PDF' : 'Text file'}</span>
      </div>
    )
  if (card.file !== 'ok' || failed)
    return (
      <div className="flex size-full flex-col items-center justify-center gap-1 text-muted-foreground">
        {card.file === 'offline' ? (
          <CloudOff className="size-5" />
        ) : (
          <ImageOff className="size-5" />
        )}
        <span className="text-[11px]">
          {card.file === 'offline'
            ? 'Drive not connected'
            : card.file === 'missing'
              ? 'File missing'
              : 'No preview'}
        </span>
      </div>
    )
  // No loading="lazy" (the grid only mounts the rows on screen), and the src is
  // taken off when the tile goes away: Chromium keeps an <img> removed while its
  // load is pending alive, with its whole tile, so scrolling past 5,000 images
  // kept ~74,000 detached nodes (and their pictures) until the window closed.
  return (
    <img
      ref={ref}
      alt=""
      draggable={false}
      decoding="async"
      onError={() => setFailed(true)}
      className={cn('size-full', fit ? 'object-contain' : 'object-cover')}
    />
  )
}

const Tile = memo(function Tile({
  card,
  col,
  cell,
  px,
  fit,
  selected,
  focused,
  current,
  onPointer,
  onOpen,
  onContextMenu
}: CellProps & { cell: number; px: number; fit: boolean }) {
  return (
    <div
      id={cellId(card.id)}
      role="gridcell"
      aria-colindex={col}
      aria-selected={selected}
      aria-label={tileLabel(card, selected)}
      data-gallery-id={card.id}
      data-selected={selected || undefined}
      onClick={onPointer}
      onDoubleClick={() => onOpen(card.id)}
      onContextMenu={(e) => onContextMenu?.(e, card.id)}
      className="group flex shrink-0 cursor-default flex-col gap-1.5 select-none"
      style={{ width: cell }}
    >
      <div
        className={cn(
          'checkerboard relative overflow-hidden rounded-lg border bg-surface transition-[box-shadow,border-color] duration-100',
          selected ? 'border-primary ring-2 ring-primary' : 'border-border',
          focused && 'outline-2 outline-offset-2 outline-ring',
          !focused && current && !selected && 'border-border-strong'
        )}
        style={{ height: cell }}
      >
        <Thumb card={card} px={px} fit={fit} />
        <span
          aria-hidden
          className={cn(
            'absolute top-1.5 left-1.5 flex size-5 items-center justify-center rounded-full border transition-opacity',
            selected
              ? 'border-primary bg-primary text-primary-foreground opacity-100'
              : 'border-white/80 bg-black/30 text-transparent opacity-0 group-hover:opacity-100'
          )}
        >
          <Check className="size-3" />
        </span>
        {card.favorite && (
          <Star
            aria-hidden
            className="absolute top-1.5 right-1.5 size-4 fill-amber-400 text-amber-500 drop-shadow"
          />
        )}
        <Badges card={card} />
      </div>
      <div className="flex min-w-0 items-center gap-1 px-0.5 text-[12px]" aria-hidden>
        <span className="truncate">{card.name || 'Untitled'}</span>
        {card.rating ? (
          <span className="ml-auto shrink-0 text-[11px] text-amber-500">
            {'★'.repeat(card.rating)}
          </span>
        ) : null}
      </div>
    </div>
  )
})

const ListRow = memo(function ListRow({
  card,
  col,
  selected,
  focused,
  current,
  onPointer,
  onOpen,
  onContextMenu
}: CellProps) {
  return (
    <div
      id={cellId(card.id)}
      role="gridcell"
      aria-colindex={col}
      aria-selected={selected}
      aria-label={tileLabel(card, selected)}
      data-gallery-id={card.id}
      data-selected={selected || undefined}
      onClick={onPointer}
      onDoubleClick={() => onOpen(card.id)}
      onContextMenu={(e) => onContextMenu?.(e, card.id)}
      className={cn(
        'flex min-w-0 flex-1 cursor-default items-center gap-3 rounded-md px-2 select-none',
        selected ? 'bg-selected' : 'hover:bg-hover',
        focused && 'outline-2 -outline-offset-2 outline-ring',
        !focused && current && !selected && 'bg-hover'
      )}
    >
      <div className="checkerboard relative size-11 shrink-0 overflow-hidden rounded border border-border bg-surface">
        <Thumb card={card} px={88} fit={false} />
      </div>
      <div className="min-w-0 flex-1" aria-hidden>
        <div className="flex items-center gap-1.5 text-[13px]">
          {card.favorite && <Star className="size-3 fill-amber-400 text-amber-500" />}
          <span className="truncate font-medium">{card.name || 'Untitled'}</span>
        </div>
        {card.prompt && (
          <div className="truncate text-[12px] text-muted-foreground">{card.prompt}</div>
        )}
      </div>
      <div
        className="hidden w-36 shrink-0 truncate text-[12px] text-muted-foreground lg:block"
        aria-hidden
      >
        {card.model ?? ORIGIN_LABEL[card.origin]}
      </div>
      <div
        className="w-20 shrink-0 text-right text-[12px] text-muted-foreground tabular-nums"
        aria-hidden
      >
        {card.width && card.height ? `${card.width}×${card.height}` : ''}
      </div>
      <div className="w-14 shrink-0 text-right text-[12px] text-amber-500" aria-hidden>
        {card.rating ? '★'.repeat(card.rating) : ''}
      </div>
      <div className="w-20 shrink-0 text-right text-[12px] text-muted-foreground" aria-hidden>
        {formatRelative(card.createdAt)}
      </div>
      <div
        className="w-14 shrink-0 text-right text-[12px] text-muted-foreground tabular-nums"
        aria-hidden
      >
        {card.costUsd !== undefined ? formatUsd(card.costUsd) : ''}
      </div>
    </div>
  )
})
