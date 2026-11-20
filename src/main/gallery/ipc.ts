// The gallery's IPC handlers (Phase 4). Every value from the window is
// checked here before it's used.

import type { ImagePatch } from '@shared/api'
import type { GalleryFilters, GalleryQuery, GallerySort, Origin, Shape } from '@shared/gallery'
import { checkId } from '../chat/validate'
import { handle } from '../ipc-guard'
import type { GalleryService } from './service'
import type { ThumbnailService } from './thumbs'

const ORIGINS: Origin[] = ['generated', 'edit', 'upload', 'tool', 'imported']
const SHAPES: Shape[] = ['square', 'portrait', 'landscape']
const SORTS: GallerySort[] = ['newest', 'oldest', 'name', 'cost', 'rating']
const MEDIA = ['image', 'video'] as const

function strings(v: unknown, name: string, max = 1000, len = 300): string[] {
  if (!Array.isArray(v) || v.length > max) throw new Error(`Invalid ${name}`)
  for (const x of v) if (typeof x !== 'string' || x.length > len) throw new Error(`Invalid ${name}`)
  return v as string[]
}

function members<T extends string>(v: unknown, list: readonly T[], name: string): T[] {
  const out = strings(v, name, list.length * 4)
  if (!out.every((x) => list.includes(x as T))) throw new Error(`Invalid ${name}`)
  return out as T[]
}

function time(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`Invalid ${name}`)
  return v
}

export function checkQuery(v: unknown): GalleryQuery {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid query')
  const q = v as Record<string, unknown>
  const out: GalleryQuery = {}
  if (q.search !== undefined) {
    if (typeof q.search !== 'string' || q.search.length > 500) throw new Error('Invalid search')
    out.search = q.search
  }
  if (q.sort !== undefined) {
    if (!SORTS.includes(q.sort as GallerySort)) throw new Error('Invalid sort')
    out.sort = q.sort as GallerySort
  }
  if (q.filters !== undefined) {
    const f = q.filters
    if (!f || typeof f !== 'object' || Array.isArray(f)) throw new Error('Invalid filters')
    const r = f as Record<string, unknown>
    const g: GalleryFilters = {}
    if (r.origins !== undefined) g.origins = members(r.origins, ORIGINS, 'origins')
    if (r.includeUploads !== undefined) g.includeUploads = r.includeUploads === true
    if (r.projectIds !== undefined) g.projectIds = strings(r.projectIds, 'projects')
    if (r.sessionIds !== undefined) g.sessionIds = strings(r.sessionIds, 'chats')
    if (r.from !== undefined) g.from = time(r.from, 'date')
    if (r.to !== undefined) g.to = time(r.to, 'date')
    if (r.providers !== undefined) g.providers = strings(r.providers, 'providers')
    if (r.models !== undefined) g.models = strings(r.models, 'models')
    if (r.favorites !== undefined) g.favorites = r.favorites === true
    if (r.minRating !== undefined) {
      const n = r.minRating
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 5)
        throw new Error('Invalid rating')
      g.minRating = n
    }
    if (r.tags !== undefined) g.tags = strings(r.tags, 'tags', 100, 40)
    if (r.tagMode !== undefined) {
      if (r.tagMode !== 'any' && r.tagMode !== 'all') throw new Error('Invalid tag mode')
      g.tagMode = r.tagMode
    }
    if (r.collectionIds !== undefined) g.collectionIds = strings(r.collectionIds, 'collections')
    if (r.shapes !== undefined) g.shapes = members(r.shapes, SHAPES, 'shapes')
    if (r.sizes !== undefined) g.sizes = strings(r.sizes, 'sizes', 200, 20)
    if (r.hasEdits !== undefined) g.hasEdits = r.hasEdits === true
    if (r.missing !== undefined) g.missing = r.missing === true
    if (r.media !== undefined) g.media = members(r.media, MEDIA, 'media')
    if (r.addons !== undefined) g.addons = strings(r.addons, 'add-ons')
    out.filters = g
  }
  return out
}

export function checkPatch(v: unknown): ImagePatch {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid change')
  const p = v as Record<string, unknown>
  const out: ImagePatch = {}
  if (p.favorite !== undefined) out.favorite = p.favorite === true
  if (p.rating !== undefined) {
    if (p.rating === null) out.rating = null
    else if (
      typeof p.rating === 'number' &&
      Number.isInteger(p.rating) &&
      p.rating >= 1 &&
      p.rating <= 5
    )
      out.rating = p.rating
    else throw new Error('Invalid rating')
  }
  if (p.setTags !== undefined) out.setTags = strings(p.setTags, 'tags', 100, 200)
  if (p.addTags !== undefined) out.addTags = strings(p.addTags, 'tags', 100, 200)
  if (p.removeTags !== undefined) out.removeTags = strings(p.removeTags, 'tags', 100, 200)
  if (p.addCollections !== undefined)
    out.addCollections = strings(p.addCollections, 'collections', 100).map((c) =>
      checkId(c, 'collection')
    )
  if (p.removeCollections !== undefined)
    out.removeCollections = strings(p.removeCollections, 'collections', 100).map((c) =>
      checkId(c, 'collection')
    )
  return out
}

function ids(v: unknown): string[] {
  return strings(v, 'ids', 100_000, 200).map((x) => checkId(x, 'image'))
}

function text(v: unknown, name: string, max: number): string {
  if (typeof v !== 'string' || v.length > max) throw new Error(`Invalid ${name}`)
  return v
}

export function registerGalleryIpc(g: GalleryService, thumbs: ThumbnailService): void {
  // Files are only looked at (stat); nothing is repaired or deleted.
  handle('gallery:checkFiles', () => thumbs.checkAll())
  handle('gallery:checkFile', (_e, id: unknown) => thumbs.check(checkId(id, 'image')))
  // The app's own cache in its data folder (the window asks you first).
  handle('thumbs:clear', () => thumbs.clear())
  handle('gallery:query', (_e, q: unknown) => g.query(checkQuery(q)))
  handle('gallery:search', (_e, q: unknown) => g.search(text(q, 'search', 500)))
  handle('gallery:detail', (_e, id: unknown) => g.detail(checkId(id, 'image')))
  handle('gallery:update', (_e, v: unknown, patch: unknown) => g.update(ids(v), checkPatch(patch)))
  handle('gallery:tags', () => g.tags())
  handle('gallery:renameTag', (_e, from: unknown, to: unknown) =>
    g.renameTag(text(from, 'tag', 200), text(to, 'tag', 200))
  )
  handle('gallery:removeTag', (_e, tag: unknown) => g.removeTag(text(tag, 'tag', 200)))
  handle('collections:list', () => g.collections())
  handle('collections:create', (_e, name: unknown) => g.createCollection(text(name, 'name', 200)))
  handle('collections:rename', (_e, id: unknown, name: unknown) =>
    g.renameCollection(checkId(id, 'collection'), text(name, 'name', 200))
  )
  handle('collections:reorder', (_e, v: unknown) =>
    g.reorderCollections(strings(v, 'collections', 1000).map((c) => checkId(c, 'collection')))
  )
}
