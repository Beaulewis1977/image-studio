// The gallery screen's state (Phase 4): the search, filters and sort, the
// view and tile size, the last result from the main process, and what's
// selected, focused and open. It lives as long as the window does, so going
// Back to the gallery finds it as you left it.

import { create } from 'zustand'
import type { Collection } from '@shared/entities'
import {
  DEFAULT_GALLERY_SETTINGS,
  type GalleryFilters,
  type GallerySettings,
  type GallerySort,
  type GalleryResult,
  type Origin
} from '@shared/gallery'
import { api } from './api'
import type { Selection } from './gallery-grid'

export interface GalleryState {
  /** Settings → Gallery were applied (once per window). */
  started: boolean
  search: string
  filters: GalleryFilters
  sort: GallerySort
  view: GallerySettings['view']
  size: number
  result: GalleryResult | null
  loading: boolean
  error: string | null
  selection: Selection
  /** The tile with the keyboard focus. */
  focusId: string | null
  /** The detail panel is open (it shows the focused image). */
  panel: boolean
  /** The full-size viewer's image. */
  viewerId: string | null
  /** Images side by side (2–4). */
  compare: string[] | null
  collections: Collection[]
  tags: { tag: string; count: number }[]
  set: (patch: Partial<GalleryState>) => void
}

export const useGallery = create<GalleryState>((set) => ({
  started: false,
  search: '',
  filters: {},
  sort: DEFAULT_GALLERY_SETTINGS.sort,
  view: DEFAULT_GALLERY_SETTINGS.view,
  size: DEFAULT_GALLERY_SETTINGS.size,
  result: null,
  loading: false,
  error: null,
  selection: { selected: new Set(), anchor: null },
  focusId: null,
  panel: false,
  viewerId: null,
  compare: null,
  collections: [],
  tags: [],
  set: (patch) => set(patch)
}))

/** The first time the gallery opens: Settings → Gallery's view, size and sort. */
export function startGallery(s: GallerySettings): void {
  const g = useGallery.getState()
  if (g.started) return
  g.set({ started: true, view: s.view, size: s.size, sort: s.sort })
}

let seq = 0

/** Run the current query (an older answer arriving late never replaces a newer one). */
export async function refreshGallery(includeUploads: boolean): Promise<void> {
  const mine = ++seq
  const g = useGallery.getState()
  g.set({ loading: true })
  try {
    const [result, collections, tags] = await Promise.all([
      api.queryGallery({
        search: g.search,
        sort: g.sort,
        filters: { ...g.filters, includeUploads }
      }),
      api.listCollections(),
      api.listTags()
    ])
    if (mine !== seq) return
    useGallery.getState().set({ result, collections, tags, loading: false, error: null })
  } catch (err) {
    if (mine !== seq) return
    useGallery.getState().set({ loading: false, error: (err as Error).message })
  }
}

/** How many filters are on (for the "Clear all" chip and the screen reader). */
export function activeFilterCount(f: GalleryFilters): number {
  let n = 0
  for (const [k, v] of Object.entries(f)) {
    if (k === 'includeUploads' || k === 'tagMode') continue
    if (Array.isArray(v) ? v.length : v !== undefined && v !== false && v !== 0) n++
  }
  return n
}

/**
 * Open the gallery on one image (from the palette, a chat, the lineage tree):
 * the search and filters that might hide it are cleared (an upload shows
 * under the Uploaded filter).
 */
export function revealImage(id: string, origin?: Origin): void {
  useGallery.getState().set({
    focusId: id,
    panel: true,
    viewerId: null,
    compare: null,
    selection: { selected: new Set([id]), anchor: id },
    search: '',
    filters: origin === 'upload' ? { origins: ['upload'] } : {}
  })
}
