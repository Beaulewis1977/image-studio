// The gallery (Phase 4): every image, searchable and filterable, in a
// virtualized grid. The header has the search (Ctrl+F), the sort, the view
// and the size slider; the chips under it filter; the grid takes the
// keyboard (see components/gallery/Grid.tsx), and right-clicking a tile
// opens its menu (Details, Open full size, Rename, Export, Trash). Results
// come from the main process's index (no file is opened to search or filter).

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { toast } from 'sonner'
import {
  Download,
  FolderInput,
  ImageOff,
  Images,
  LayoutGrid,
  Library,
  List,
  Maximize2,
  MoreHorizontal,
  PanelRight,
  PencilLine,
  Search,
  SearchX,
  Square,
  Trash2,
  X,
  Printer
} from 'lucide-react'
import { PrintSaveDialog } from '@/components/print/PrintSaveDialog'
import { GALLERY_SIZE, type GallerySettings, type GallerySort } from '@shared/gallery'
import { api, errorMessage } from '@/lib/api'
import { useApp } from '@/lib/store'
import { useHotkeys } from '@/lib/hotkeys'
import { providerLabel, useCatalog } from '@/lib/models'
import {
  activeFilterCount,
  refreshGallery,
  revealImage,
  startGallery,
  trashImages,
  useGallery
} from '@/lib/gallery'
import { ImportDialog, LocateDialog } from '@/components/gallery/FileDialogs'
import { ExportDialog } from '@/components/gallery/ExportDialog'
import { CompareDialog } from '@/components/gallery/Compare'
import { BulkBar } from '@/components/gallery/BulkBar'
import { ContextActions, type MenuAction } from '@/components/ActionMenu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { keepVisible } from '@/lib/gallery-grid'
import { EmptyState } from '@/components/EmptyState'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Segmented } from '@/components/ui/segmented'
import { Slider } from '@/components/ui/slider'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Grid } from '@/components/gallery/Grid'
import { FilterBar } from '@/components/gallery/Filters'
import { DetailPanel } from '@/components/gallery/DetailPanel'
import { CollectionsDialog } from '@/components/gallery/Labels'
import { Viewer } from '@/components/edit/Viewer'
import type { Asset } from '@shared/entities'

const SORT_LABEL: Record<GallerySort, string> = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  name: 'Name',
  cost: 'Cost',
  rating: 'Rating'
}

export function GalleryView() {
  const settings = useApp((s) => s.settings.gallery)
  const catalog = useCatalog()
  const g = useGallery()
  const searchRef = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(g.search)
  const [manage, setManage] = useState(false)
  const [viewerAsset, setViewerAsset] = useState<Asset | null>(null)
  const [locateAsset, setLocateAsset] = useState<Asset | null>(null)
  useEffect(() => {
    let live = true
    void (g.locateId ? api.getAsset(g.locateId) : Promise.resolve(null)).then((a) => {
      if (live) setLocateAsset(a)
    })
    return () => {
      live = false
    }
  }, [g.locateId])
  // The viewer needs the image's record.
  useEffect(() => {
    let live = true
    void (g.viewerId ? api.getAsset(g.viewerId) : Promise.resolve(null)).then((a) => {
      if (live) setViewerAsset(a)
    })
    return () => {
      live = false
    }
  }, [g.viewerId])

  useEffect(() => startGallery(settings), [settings])

  // Re-query when what's asked changes, and when the main process says images changed.
  const includeUploads = settings.includeUploads
  useEffect(() => {
    void refreshGallery(includeUploads)
  }, [g.search, g.filters, g.sort, includeUploads])
  useEffect(() => {
    const off = api.onGalleryChanged(() => void refreshGallery(includeUploads))
    return off
  }, [includeUploads])
  // Files moved or deleted in Explorer show as missing: check when the gallery
  // opens and when the window comes back (stat only; nothing is changed).
  useEffect(() => {
    void api.checkFiles().catch(() => undefined)
    const onFocus = (): void => void api.checkFiles().catch(() => undefined)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  // The search box waits for a pause in typing.
  useEffect(() => {
    if (draft === g.search) return
    const t = setTimeout(() => useGallery.getState().set({ search: draft }), 150)
    return () => clearTimeout(t)
  }, [draft, g.search])

  const cards = useMemo(() => g.result?.cards ?? [], [g.result])
  const ids = useMemo(() => cards.map((c) => c.id), [cards])
  // A search or filter change keeps only the selected images still shown.
  useEffect(() => {
    const s = useGallery.getState()
    const next = keepVisible(s.selection, ids)
    if (next !== s.selection) s.set({ selection: next })
  }, [ids])

  useHotkeys([
    {
      combo: 'mod+f',
      handler: () => {
        searchRef.current?.focus()
        searchRef.current?.select()
      },
      allowInInput: true
    },
    { combo: 'mod+=', handler: () => setSize(g.size + GALLERY_SIZE.step * 3) },
    { combo: 'mod+-', handler: () => setSize(g.size - GALLERY_SIZE.step * 3) }
  ])

  const setSize = (v: number): void =>
    g.set({ size: Math.min(GALLERY_SIZE.max, Math.max(GALLERY_SIZE.min, v)) })

  const targets = useCallback((id: string | null): string[] => {
    const s = useGallery.getState()
    if (s.selection.selected.size) return [...s.selection.selected]
    return id ? [id] : []
  }, [])

  const update = useCallback(
    async (ids: string[], patch: Parameters<typeof api.updateImages>[1], done?: string) => {
      if (!ids.length) return
      try {
        await api.updateImages(ids, patch)
        if (done) toast.success(done)
      } catch (err) {
        toast.error(errorMessage(err))
      }
    },
    []
  )

  const onKey = (e: KeyboardEvent<HTMLDivElement>, id: string | null): boolean => {
    if (e.ctrlKey || e.metaKey || e.altKey) return false
    const s = useGallery.getState()
    if (e.key === 'Escape') {
      if (s.viewerId) s.set({ viewerId: null })
      else if (s.panel) s.set({ panel: false })
      else if (s.selection.selected.size)
        s.set({ selection: { selected: new Set(), anchor: null } })
      else return false
      return true
    }
    const list = targets(id)
    if (e.key === 'Delete' && list.length) {
      void trashImages(list)
      return true
    }
    if (e.key.toLowerCase() === 'c' && list.length >= 2 && list.length <= 4) {
      s.set({ compare: list })
      return true
    }
    if (e.key.toLowerCase() === 'e' && list.length) {
      s.set({ exportIds: list })
      return true
    }
    if (e.key === 'F2' && id) {
      s.set({ focusId: id, panel: true, renamingId: id })
      return true
    }
    if (e.key.toLowerCase() === 'f' && list.length) {
      const cardsNow = s.result?.cards ?? []
      const allFav = list.every((x) => cardsNow.find((c) => c.id === x)?.favorite)
      void update(list, { favorite: !allFav })
      return true
    }
    if (/^[0-5]$/.test(e.key) && list.length) {
      const r = Number(e.key)
      void update(list, { rating: r === 0 ? null : r })
      return true
    }
    return false
  }

  // The right-click menu: on a tile that isn't selected, it selects just that one first.
  const [menuId, setMenuId] = useState<string | null>(null)
  const onTileMenu = (e: MouseEvent): void => {
    const el = (e.target as Element).closest<HTMLElement>('[data-gallery-id]')
    // The menu key (or Shift+F10) on the grid: the focused tile. A right-click
    // on the grid's empty space: no menu.
    const fromKeyboard = e.button !== 2 && (e.target as Element).matches('[data-gallery-grid]')
    const id = el?.dataset.galleryId ?? (fromKeyboard ? g.focusId : null)
    if (!id) {
      e.preventDefault()
      return
    }
    setMenuId(id)
    const s = useGallery.getState()
    s.set({
      focusId: id,
      ...(s.selection.selected.has(id)
        ? {}
        : { selection: { selected: new Set([id]), anchor: id } })
    })
  }
  const menuActions = (id: string | null): MenuAction[] => {
    if (!id) return []
    const list = targets(id)
    const many = list.length > 1 ? ` ${images(list.length)}` : ''
    return [
      {
        key: 'details',
        label: 'Show details',
        icon: <PanelRight />,
        shortcut: 'Enter',
        onSelect: () => g.set({ focusId: id, panel: true })
      },
      {
        key: 'open',
        label: 'Open full size',
        icon: <Maximize2 />,
        onSelect: () => g.set({ focusId: id, viewerId: id })
      },
      {
        key: 'rename',
        label: 'Rename…',
        icon: <PencilLine />,
        shortcut: 'F2',
        keepFocus: true,
        onSelect: () => g.set({ focusId: id, panel: true, renamingId: id })
      },
      {
        key: 'export',
        label: `Export${many}…`,
        icon: <Download />,
        shortcut: 'E',
        separator: true,
        onSelect: () => g.set({ exportIds: list })
      },
      {
        key: 'print',
        label: `Save${many} for print…`,
        icon: <Printer />,
        onSelect: () => g.set({ printIds: list })
      },
      {
        key: 'trash',
        label: `Move${many} to Trash`,
        icon: <Trash2 />,
        shortcut: 'Delete',
        onSelect: () => void trashImages(list)
      }
    ]
  }

  const result = g.result
  const filtered = activeFilterCount(g.filters) > 0 || !!g.search.trim()
  const selectedCount = g.selection.selected.size
  const announce = result
    ? `${images(cards.length)}${filtered ? ` of ${result.total}` : ''}${
        selectedCount ? `, ${selectedCount} selected` : ''
      }`
    : 'Loading images'

  return (
    <main aria-label="Gallery" className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-6 pt-5 pb-3">
        <div className="mr-2 min-w-0">
          <h1 className="text-[18px] font-semibold tracking-[-0.015em]">Gallery</h1>
          <div className="text-[12.5px] text-muted-foreground" data-gallery-count>
            {result
              ? filtered
                ? `${cards.length.toLocaleString()} of ${images(result.total)}`
                : images(result.total)
              : ' '}
          </div>
        </div>
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && draft) {
                e.stopPropagation()
                setDraft('')
                g.set({ search: '' })
              }
              if (e.key === 'ArrowDown' || e.key === 'Enter') {
                e.preventDefault()
                document.querySelector<HTMLElement>('[data-gallery-grid]')?.focus()
              }
            }}
            placeholder="Search prompts, names and tags"
            aria-label="Search images"
            className="h-8 pr-8 pl-8"
            data-gallery-search
          />
          {draft && (
            <button
              type="button"
              aria-label="Clear the search"
              onClick={() => {
                setDraft('')
                g.set({ search: '' })
              }}
              className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-hover"
            >
              <X className="size-3" />
            </button>
          )}
        </div>
        <Select value={g.sort} onValueChange={(v) => g.set({ sort: v as GallerySort })}>
          <SelectTrigger className="h-8 w-36" aria-label="Sort by">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(Object.keys(SORT_LABEL) as GallerySort[]).map((s) => (
              <SelectItem key={s} value={s}>
                {SORT_LABEL[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Segmented<GallerySettings['view']>
          ariaLabel="View"
          value={g.view}
          onChange={(view) => g.set({ view })}
          options={[
            { value: 'square', label: <Square className="size-3.5" />, title: 'Square tiles' },
            { value: 'fit', label: <LayoutGrid className="size-3.5" />, title: 'Whole images' },
            { value: 'list', label: <List className="size-3.5" />, title: 'List' }
          ]}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon-sm" variant="ghost" aria-label="Gallery actions" data-gallery-menu>
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => g.set({ importing: true })}>
              <FolderInput /> Import from library folder…
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() =>
                void api.checkFiles().then(
                  (n) =>
                    toast(
                      n
                        ? `${n} image${n === 1 ? '’s file isn’t' : 's’ files aren’t'} where ${n === 1 ? 'it was' : 'they were'} saved`
                        : 'Every image’s file is there',
                      n
                        ? { description: 'Use the Missing files filter, then Locate… on each.' }
                        : undefined
                    ),
                  (e: unknown) => toast.error(errorMessage(e))
                )
              }
            >
              <ImageOff /> Check for missing files
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setManage(true)}>
              <Library /> Manage collections…
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {g.view !== 'list' && (
          <Slider
            className="w-28"
            aria-label="Thumbnail size"
            min={GALLERY_SIZE.min}
            max={GALLERY_SIZE.max}
            step={GALLERY_SIZE.step}
            value={[g.size]}
            onValueChange={([v]) => setSize(v ?? g.size)}
          />
        )}
      </header>
      {result && (
        <FilterBar
          result={result}
          filters={g.filters}
          onChange={(filters) => g.set({ filters })}
          providerLabel={(id) => providerLabel(catalog, id)}
          onManageCollections={() => setManage(true)}
        />
      )}
      <div role="status" aria-live="polite" className="sr-only" data-gallery-announce>
        {announce}
      </div>
      {g.error && (
        <div className="mx-6 mb-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12.5px]">
          The gallery couldn’t load: {g.error}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {result && cards.length === 0 ? (
          result.total === 0 ? (
            <EmptyState
              className="flex-1"
              icon={<Images />}
              title="Your images will appear here"
              action={
                <Button size="sm" variant="outline" onClick={() => void newChat()}>
                  Start a chat
                </Button>
              }
            >
              Every image you make is saved to your library folder and shows here, with its prompt,
              model and cost.
            </EmptyState>
          ) : (
            <EmptyState
              className="flex-1"
              icon={<SearchX />}
              title="No images match"
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setDraft('')
                    g.set({ search: '', filters: {} })
                  }}
                >
                  Clear the search and filters
                </Button>
              }
            >
              Nothing matches {g.search ? `“${g.search}”` : 'these filters'}.
            </EmptyState>
          )
        ) : (
          <ContextActions actions={menuActions(menuId)} data-tile-menu={menuId ?? undefined}>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col" onContextMenu={onTileMenu}>
              <Grid
                cards={cards}
                view={g.view}
                size={g.size}
                selection={g.selection}
                focusId={g.focusId}
                onFocus={(focusId) => g.set({ focusId })}
                onSelection={(selection) => g.set({ selection })}
                onEnter={(id) => g.set({ focusId: id, panel: true })}
                onOpen={(id) => g.set({ focusId: id, viewerId: id })}
                onKey={onKey}
                label={`Images: ${announce}`}
              />
            </div>
          </ContextActions>
        )}
        {g.panel && g.focusId && (
          <DetailPanel
            id={g.focusId}
            onClose={() => {
              g.set({ panel: false })
              document.querySelector<HTMLElement>('[data-gallery-grid]')?.focus()
            }}
            onOpenViewer={(id) => g.set({ viewerId: id })}
            footer={(d) => (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={d.file !== 'ok'}
                  onClick={() => g.set({ exportIds: [d.asset.id] })}
                  data-export-one
                >
                  <Download /> Export…
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={d.file !== 'ok'}
                  onClick={() => g.set({ printIds: [d.asset.id] })}
                  data-print-one
                >
                  <Printer /> Save for print…
                </Button>
              </>
            )}
            onSelectVersion={(id) => {
              if (ids.includes(id))
                g.set({ focusId: id, selection: { selected: new Set([id]), anchor: id } })
              else
                void api
                  .getAsset(id)
                  .then((a) => a && revealImage(id, a.source === 'upload' ? 'upload' : undefined))
            }}
          />
        )}
      </div>
      {selectedCount > 0 && (
        <BulkBar
          ids={[...g.selection.selected]}
          allFavorite={[...g.selection.selected].every(
            (id) => cards.find((c) => c.id === id)?.favorite
          )}
        />
      )}
      {viewerAsset && (
        <Viewer
          key={viewerAsset.id}
          asset={viewerAsset}
          open
          onOpenChange={(o) => !o && g.set({ viewerId: null })}
        />
      )}
      <CollectionsDialog
        open={manage}
        onOpenChange={setManage}
        onTrash={(id) =>
          void api.trashCollection(id).then(
            (item) => {
              void refreshGallery(includeUploads)
              toast.success('Moved the collection to the Trash', {
                description: 'Its images weren’t touched.',
                action: {
                  label: 'Undo',
                  onClick: () => void api.restoreFromTrash([item.id]).catch(() => undefined)
                }
              })
            },
            (e: unknown) => toast.error(errorMessage(e))
          )
        }
      />
      {g.importing && <ImportDialog onClose={() => g.set({ importing: false })} />}
      {g.exportIds && <ExportDialog ids={g.exportIds} onClose={() => g.set({ exportIds: null })} />}
      {g.printIds && <PrintSaveDialog ids={g.printIds} onClose={() => g.set({ printIds: null })} />}
      {g.compare && <CompareDialog ids={g.compare} onClose={() => g.set({ compare: null })} />}
      {locateAsset && (
        <LocateDialog
          key={locateAsset.id}
          id={locateAsset.id}
          name={locateAsset.name}
          recorded={locateAsset}
          onClose={() => g.set({ locateId: null })}
        />
      )}
    </main>
  )
}

const images = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'image' : 'images'}`

async function newChat(): Promise<void> {
  const s = await api.createSession(null)
  useApp.getState().set({ view: 'session', sessionId: s.id })
}
