// The gallery's IPC handlers (Phase 4). Every value from the window is
// checked here before it's used.

import type { ImagePatch } from '@shared/api'
import type { GalleryFilters, GalleryQuery, GallerySort, Origin, Shape } from '@shared/gallery'
import { checkId } from '../chat/validate'
import { handle } from '../ipc-guard'
import type { TrashService } from '../services/trash'
import { EXPORT_FIELDS, packGalleryResult } from '@shared/gallery'
import type { MetadataExport } from '@shared/types'
import { previewExport, runExport, type ExportDeps, type ExportOptions } from './export'
import { FileOpError, type FileOps } from './files'
import type { GalleryService } from './service'
import type { PrintSaveService } from './print-save'
import type { PrintSize } from '@shared/print'
import { printSizeSchema } from '@shared/settings-schema'
import type { ThumbnailService } from './thumbs'

export interface GalleryIpcDeps {
  gallery: GalleryService
  thumbs: ThumbnailService
  files: FileOps
  trash: TrashService
  /** The native "choose an image" dialog (a path only the main process sees). */
  pickImage: (title: string, defaultPath: string) => Promise<string | null>
  /** The native "choose a folder" dialog for exports (fixtures mode: its own exports folder). */
  pickExportFolder: () => Promise<string | null>
  libraryDir: () => string
  exportDeps: ExportDeps
  /** Save for print (Phase 14c; the PC window only: not on the phone's allow-list). */
  print: PrintSaveService
}

const METADATA_KINDS: MetadataExport[] = ['none', 'sidecar', 'png-text']

export function checkExportOptions(v: unknown): ExportOptions {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid export options')
  const o = v as Record<string, unknown>
  return {
    metadata: members([o.metadata], METADATA_KINDS, 'metadata')[0],
    fields: members(o.fields, EXPORT_FIELDS, 'fields'),
    removeLocation: o.removeLocation === true
  }
}

/** File operation errors carry a message for you; anything else is logged and summed up. */
async function friendly<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (err) {
    if (err instanceof FileOpError) throw new Error(err.message, { cause: err })
    throw err
  }
}

const ORIGINS: Origin[] = ['generated', 'edit', 'upload', 'tool', 'imported']
const SHAPES: Shape[] = ['square', 'portrait', 'landscape']
const SORTS: GallerySort[] = ['newest', 'oldest', 'name', 'cost', 'rating']
const MEDIA = ['image', 'video', 'audio', 'document'] as const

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

export function registerGalleryIpc(d: GalleryIpcDeps): void {
  const { gallery: g, thumbs, files, trash } = d
  // Files are only looked at (stat); nothing is repaired or deleted.
  handle('gallery:checkFiles', () => thumbs.checkAll())
  handle('gallery:checkFile', (_e, id: unknown) => thumbs.check(checkId(id, 'image')))
  // The app's own cache in its data folder (the window asks you first).
  handle('thumbs:clear', () => thumbs.clear())
  // Packed into columns to cross IPC (the preload and the phone unpack it).
  handle('gallery:query', (_e, q: unknown) => packGalleryResult(g.query(checkQuery(q))))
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
  handle('collections:trash', (_e, id: unknown) =>
    trash.trash('collection', checkId(id, 'collection'))
  )

  // ─── Files (your files change only through what you click here) ───
  handle('gallery:trash', async (_e, v: unknown) => {
    const list = ids(v)
    const items = await trash.trashImages(list)
    for (const id of list) g.setFileState(id, 'ok')
    return items
  })
  handle('gallery:renameEffect', (_e, id: unknown) =>
    friendly(() => files.renameEffect(checkId(id, 'image')))
  )
  handle('gallery:rename', (_e, id: unknown, name: unknown) =>
    friendly(() => files.rename(checkId(id, 'image'), text(name, 'name', 500)))
  )
  handle('gallery:locatePick', (_e, id: unknown) =>
    friendly(async () => {
      const aid = checkId(id, 'image')
      const path = await d.pickImage('Locate the image', d.libraryDir())
      return path ? files.checkLocate(aid, path) : null
    })
  )
  handle('gallery:locate', (_e, id: unknown, token: unknown) =>
    friendly(async () => {
      const r = await files.locate(checkId(id, 'image'), text(token, 'token', 100))
      await thumbs.check(r.asset.id)
      return r
    })
  )
  handle('gallery:locateOthers', (_e, v: unknown) =>
    friendly(async () => {
      if (!Array.isArray(v) || v.length > 500) throw new Error('Invalid images')
      let n = 0
      for (const x of v as { id?: unknown; token?: unknown }[]) {
        const id = checkId(x?.id, 'image')
        await files.locate(id, text(x?.token, 'token', 100)).then(
          () => n++,
          () => undefined
        )
        await thumbs.check(id)
      }
      return n
    })
  )
  handle('gallery:scanLibrary', () => friendly(() => files.scanLibrary()))
  handle('gallery:exportPreview', (_e, v: unknown, o: unknown) =>
    previewExport(d.exportDeps, ids(v), checkExportOptions(o))
  )
  handle('gallery:export', async (_e, v: unknown, o: unknown) => {
    const list = ids(v)
    const opts = checkExportOptions(o)
    const folder = await d.pickExportFolder()
    if (!folder) return null
    return runExport(d.exportDeps, list, opts, folder)
  })
  const printOverride = (v: unknown): PrintSize | undefined => {
    if (v === undefined || v === null) return undefined
    const r = printSizeSchema.safeParse(v)
    if (!r.success) throw new Error('Invalid print size')
    return r.data
  }
  handle('print:plan', (_e, v: unknown, p: unknown) => d.print.plan(ids(v), printOverride(p)))
  handle('print:folder', (_e, v: unknown) => d.print.chooseFolder(ids(v)))
  handle('print:save', (_e, token: unknown, v: unknown, o: unknown) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('Invalid options')
    const x = o as Record<string, unknown>
    return d.print.save(text(token, 'token', 100), ids(v), {
      print: printOverride(x.print),
      keepBoth: x.keepBoth === true,
      cropOk: x.cropOk === true
    })
  })
  handle('print:open', (_e, token: unknown) => d.print.open(text(token, 'token', 100)))
  handle('print:show', (_e, token: unknown) => d.print.show(text(token, 'token', 100)))
  handle('gallery:importFiles', (_e, token: unknown, v: unknown) =>
    friendly(() => files.importFiles(text(token, 'token', 100), strings(v, 'files', 5000, 12)))
  )
  handle('trash:restoreImage', async (_e, id: unknown) => {
    const aid = checkId(id, 'image')
    const item = trash
      .list()
      .find((i) => i.entries.some((e) => e.kind === 'image' && e.record.id === aid))
    if (!item) throw new Error('That image isn’t in the Trash any more.')
    return trash.restore([item.id], [aid])
  })

  handle('collections:reorder', (_e, v: unknown) =>
    g.reorderCollections(strings(v, 'collections', 1000).map((c) => checkId(c, 'collection')))
  )
}
