// The Files page's entries (Phase 12a): a virtualized list or grid of a
// folder (or a search's hits), each with its thumbnail (images only, never an
// online-only file) or an icon. Click selects (the preview pane reads it after
// a moment), double-click or Enter opens a folder, Backspace or Alt+↑ goes up.
// Links and shortcuts are shown in italics with their own icon: never followed.
// A list row keeps its name at least 160 px wide: a narrow list drops the Type
// column first, then Modified (Size stays).

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { Cloud, File, FileImage, FileSymlink, FileText, Folder, Link2 } from 'lucide-react'
import { fileTypeOf } from '@shared/files'
import { formatBytes } from '@shared/format'
import { kindWords, samePath, thumbUrl, type FileItem } from '@/lib/files'
import { cn } from '@/lib/utils'

const TILE = 132
const GAP = 10
const LIST_ROW = 36

// A list row (px): its padding, the thumbnail and the gap after it, the name
// (never narrower than NAME_MIN), then the columns. A narrow row drops Type
// first, then Modified; Size always stays.
const ROW_PAD = 16
const ROW_THUMB = 28
const ROW_GAP = 10
const NAME_MIN = 160
const COL = { type: 160, size: 64, modified: 128 }

/** The columns a list row `width` px wide shows beside a name of at least NAME_MIN. */
function listColumns(width: number): { type: boolean; modified: boolean } {
  const base = ROW_PAD + ROW_THUMB + ROW_GAP + NAME_MIN + ROW_GAP + COL.size
  const modified = width >= base + ROW_GAP + COL.modified
  const type = modified && width >= base + 2 * ROW_GAP + COL.modified + COL.type
  return { type, modified }
}

function ItemIcon({ item, className }: { item: FileItem; className?: string }) {
  const c = cn('shrink-0 text-muted-foreground', className)
  if (item.kind === 'folder') return <Folder className={c} aria-hidden />
  if (item.kind === 'link') return <Link2 className={c} aria-hidden />
  if (item.kind === 'shortcut') return <FileSymlink className={c} aria-hidden />
  if (item.onlineOnly) return <Cloud className={c} aria-hidden />
  const t = fileTypeOf(item.name)
  if (t === 'image') return <FileImage className={c} aria-hidden />
  if (t === 'text' || t === 'pdf') return <FileText className={c} aria-hidden />
  return <File className={c} aria-hidden />
}

/** An image's thumbnail (made in the main process, kept in memory), or its icon. */
function Thumb({ folderId, item, size }: { folderId: string; item: FileItem; size: 256 | 512 }) {
  const [url, setUrl] = useState<string | null>(null)
  const wants = item.kind === 'file' && !item.onlineOnly && fileTypeOf(item.name) === 'image'
  useEffect(() => {
    if (!wants) return
    let live = true
    void thumbUrl(folderId, item.path, size, item.modified).then((u) => {
      if (live) setUrl(u)
    })
    return () => {
      live = false
    }
  }, [wants, folderId, item.path, item.modified, size])
  if (!wants || !url) return <ItemIcon item={item} className={size === 256 ? 'size-4' : 'size-8'} />
  return (
    <img
      src={url}
      alt=""
      draggable={false}
      className="size-full rounded-[3px] object-cover"
      data-file-thumb
    />
  )
}

export function FileList({
  folderId,
  items,
  layout,
  selected,
  label,
  onSelect,
  onOpen,
  onUp
}: {
  folderId: string
  items: FileItem[]
  layout: 'list' | 'grid'
  selected: string[] | null
  label: string
  onSelect: (item: FileItem) => void
  onOpen: (item: FileItem) => void
  onUp: () => void
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const measure = (): void => setWidth(Math.max(0, el.clientWidth - 16))
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const grid = layout === 'grid'
  const shown = listColumns(width)
  const cols = grid ? Math.max(1, Math.floor((width + GAP) / (TILE + GAP))) : 1
  const rowH = grid ? TILE + 30 + GAP : LIST_ROW
  const rows = Math.ceil(items.length / cols)
  // TanStack Virtual's hook can't be memoized by the React Compiler (it
  // skips this component, which is what we want); the lint note is expected.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowH,
    overscan: 6,
    paddingStart: 4,
    paddingEnd: 8
  })
  useEffect(() => virtualizer.measure(), [virtualizer, rowH, cols])
  const index = selected ? items.findIndex((i) => samePath(i.path, selected)) : -1
  useEffect(() => {
    if (index >= 0) virtualizer.scrollToIndex(Math.floor(index / cols), { align: 'auto' })
  }, [index, cols, virtualizer])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Backspace' || (e.altKey && e.key === 'ArrowUp')) {
      e.preventDefault()
      onUp()
      return
    }
    const cur = index
    const move: Record<string, number> = {
      ArrowDown: cols,
      ArrowUp: -cols,
      ...(grid ? { ArrowRight: 1, ArrowLeft: -1 } : {})
    }
    let to: number | null = null
    if (e.key in move && !e.altKey) to = cur < 0 ? 0 : cur + move[e.key]
    else if (e.key === 'Home') to = 0
    else if (e.key === 'End') to = items.length - 1
    if (to !== null) {
      e.preventDefault()
      const item = items[Math.max(0, Math.min(items.length - 1, to))]
      if (item) onSelect(item)
      return
    }
    if (e.key === 'Enter' && cur >= 0) {
      e.preventDefault()
      onOpen(items[cur])
    }
  }

  const option = (item: FileItem, i: number) => {
    const on = i === index
    const unfollowed = item.kind === 'link' || item.kind === 'shortcut'
    return (
      <div
        key={item.path.join('/')}
        id={`file-opt-${i}`}
        role="option"
        aria-selected={on}
        data-file-name={item.name}
        data-file-kind={item.kind}
        title={`${item.where ? `${item.where} › ` : ''}${item.name} · ${kindWords(item)}`}
        onClick={() => onSelect(item)}
        onDoubleClick={() => onOpen(item)}
        className={cn(
          'cursor-default select-none',
          on ? 'bg-accent-soft' : 'hover:bg-secondary/60',
          unfollowed && 'italic',
          grid
            ? 'flex flex-col gap-1 rounded-md p-1.5'
            : 'flex h-9 items-center gap-2.5 rounded-md px-2 text-[13px]'
        )}
        style={grid ? { width: TILE } : undefined}
      >
        {grid ? (
          <>
            <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded bg-secondary/50">
              <Thumb folderId={folderId} item={item} size={512} />
            </div>
            <div className="truncate px-0.5 text-xs">{item.name}</div>
          </>
        ) : (
          <>
            <div className="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded bg-secondary/40">
              <Thumb folderId={folderId} item={item} size={256} />
            </div>
            <div className="flex-1" style={{ minWidth: NAME_MIN }} data-col="name">
              <div className="truncate">{item.name}</div>
              {item.where && (
                <div className="truncate text-2xs text-muted-foreground">{item.where}</div>
              )}
            </div>
            {shown.type && (
              <div
                className="shrink-0 truncate text-xs text-muted-foreground"
                style={{ width: COL.type }}
                data-col="type"
              >
                {kindWords(item)}
              </div>
            )}
            <div
              className="shrink-0 text-right text-xs text-muted-foreground tabular-nums"
              style={{ width: COL.size }}
              data-col="size"
            >
              {item.kind === 'file' || item.kind === 'shortcut' ? formatBytes(item.size) : ''}
            </div>
            {shown.modified && (
              <div
                className="shrink-0 text-right text-xs text-muted-foreground tabular-nums"
                style={{ width: COL.modified }}
                data-col="modified"
              >
                {item.modified ? new Date(item.modified).toLocaleDateString() : ''}
              </div>
            )}
          </>
        )}
      </div>
    )
  }

  return (
    <div
      ref={scrollRef}
      role="listbox"
      aria-label={label}
      tabIndex={0}
      aria-activedescendant={index >= 0 ? `file-opt-${index}` : undefined}
      onKeyDown={onKeyDown}
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset"
      data-files-list={layout}
    >
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={row.key}
            className={cn('absolute right-0 left-0', grid && 'flex')}
            style={{ top: row.start, height: row.size, gap: grid ? GAP : undefined }}
          >
            {items
              .slice(row.index * cols, row.index * cols + cols)
              .map((item, k) => option(item, row.index * cols + k))}
          </div>
        ))}
      </div>
    </div>
  )
}
