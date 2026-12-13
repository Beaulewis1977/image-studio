// The gallery part of the browser tests' window.studio (Phase 4): sample
// images (generated, edits, an upload, a tool output, one missing file),
// collections and tags, queried with the real query engine. No disk.

import type { ImageDetail, StudioApi } from '../../src/shared/api'
import type { Asset, Collection, Project, Session, TrashItem } from '../../src/shared/entities'
import type { FileState, RenameEffect } from '../../src/shared/gallery'
import { cleanTag, isGalleryAsset, uniqueTags } from '../../src/shared/gallery'
import { runQuery, searchImages } from '../../src/main/gallery/query'
import { parentOf } from '../../src/main/edits/lineage'

export interface GalleryStubState {
  images: Asset[]
  collections: Collection[]
  files: Record<string, FileState>
  /** Renaming finds the file open in another app. */
  renameBusy?: boolean
  /** What renaming does (default: the file too). */
  renameEffect?: RenameEffect
  /** Checking what a rename does fails with this message (e.g. the drive isn't there). */
  renameEffectError?: string
  /** A rename is held until the test releases it (stub.gallery.renameHold), to see the dialog while it works. */
  renameHold?: (() => void)[] | null
}

const WORDS = [
  'red fox',
  'harbor at dusk',
  'neon city',
  'product shot',
  'pixel art castle',
  'mascot wave',
  'forest path',
  'night sky',
  'robot barista',
  'paper lantern'
]

/** Sample gallery images (ids `img-1` …), with `count` extra generated ones. */
export function sampleGallery(
  sessions: readonly Session[],
  now: number,
  count = 0
): GalleryStubState {
  const H = 3_600_000
  const lib = 'C:\\Users\\alex\\Pictures\\Image Studio'
  const base = (i: number, over: Partial<Asset> = {}): Asset => {
    const name = WORDS[(i - 1) % WORDS.length]
    const s = sessions[(i - 1) % sessions.length]
    return {
      id: `img-${i}`,
      path: `${lib}\\${name}_${i}.png`,
      name,
      width: i % 3 === 0 ? 1536 : 1024,
      height: i % 4 === 0 ? 1536 : 1024,
      bytes: 1_200_000 + i,
      format: 'png',
      mime: 'image/png',
      prompt: `a ${name}, soft light`,
      imageModel: i % 2 ? 'gpt-image-2.6-sunburst' : 'gpt-image-2.5',
      imageRef: { provider: 'openai', model: i % 2 ? 'gpt-image-2.6-sunburst' : 'gpt-image-2.5' },
      options: { size: '1024x1024', quality: 'low' },
      costUsd: 0.01 * i,
      cost: { lines: [], usd: 0.01 * i, unknown: false },
      sessionId: s?.id ?? null,
      messageId: `m-${i}`,
      createdAt: now - i * H,
      source: 'generated',
      ...over
    }
  }
  const images: Asset[] = [
    base(1, { favorite: true, tags: ['brand', 'fox'], rating: 5, collectionIds: ['c-1'] }),
    base(2, {
      name: 'red fox at night',
      parentId: 'img-1',
      lineage: { kind: 'edit', parentId: 'img-1', inputIds: ['img-1'] },
      tags: ['fox']
    }),
    base(3, { tags: ['brand'], collectionIds: ['c-1'] }),
    base(4, { favorite: true }),
    base(5, {
      source: 'upload',
      name: 'holiday photo',
      originalName: 'IMG_2041.jpg',
      format: 'jpg',
      path: 'C:\\Users\\alex\\AppData\\Roaming\\ImageStudio\\uploads\\u-5.jpg'
    }),
    base(6, {
      source: 'tool',
      name: 'chart.png',
      tool: { name: 'run_python', source: { kind: 'hosted', addonId: 'code-sandbox' } }
    }),
    base(7, { name: 'lost harbor' }),
    // Made with Google's Nano Banana 2.1 (Phase 9a: the gallery's Provider filter).
    base(8, {
      imageModel: 'gemini-nano-banana-2.1',
      imageRef: { provider: 'google', model: 'gemini-nano-banana-2.1' }
    }),
    // Not gallery items: a mask layer, and a copy made to send.
    { ...base(9), source: 'mask', layerFor: 'img-1' },
    { ...base(10), derivedFrom: { assetId: 'img-5', changes: ['no-location'] } }
  ]
  for (let i = 0; i < count; i++) images.push(base(100 + i))
  return {
    images,
    collections: [
      { id: 'c-1', name: 'Brand kit picks', order: 1, createdAt: now - 10 * H, updatedAt: now },
      { id: 'c-2', name: 'Book covers', order: 2, createdAt: now - 9 * H, updatedAt: now }
    ],
    files: { 'img-7': 'missing' }
  }
}

type GalleryApi = Pick<
  StudioApi,
  | 'queryGallery'
  | 'searchImages'
  | 'imageDetail'
  | 'updateImages'
  | 'listTags'
  | 'renameTag'
  | 'removeTag'
  | 'listCollections'
  | 'checkFiles'
  | 'checkFile'
  | 'clearThumbnails'
  | 'trashImages'
  | 'trashCollection'
  | 'restoreImage'
  | 'renameEffect'
  | 'renameImage'
  | 'locatePick'
  | 'locate'
  | 'locateOthers'
  | 'scanLibrary'
  | 'importFiles'
  | 'exportPreview'
  | 'exportImages'
  | 'createCollection'
  | 'renameCollection'
  | 'reorderCollections'
  | 'onGalleryChanged'
>

export interface StubTrash {
  add: (item: TrashItem) => void
  list: () => TrashItem[]
  set: (items: TrashItem[]) => void
}

export function stubGalleryApi(
  g: GalleryStubState,
  projects: () => readonly Project[],
  sessions: () => readonly Session[],
  log: (name: string, ...args: unknown[]) => void,
  trash: StubTrash
): GalleryApi & {
  changed: () => void
  restoreItems: (
    ids: string[],
    only?: string[]
  ) => Promise<{ restored: number; renamed: string[]; unavailable: string[] }>
} {
  const listeners = new Set<() => void>()
  const changed = (): void => {
    for (const l of listeners) l()
  }
  const put = (a: Asset): void => {
    const i = g.images.findIndex((x) => x.id === a.id)
    if (i >= 0) g.images[i] = a
  }
  const collections = (): Collection[] => [...g.collections].sort((a, b) => a.order - b.order)
  let n = 0
  const restoreItems = async (
    ids: string[],
    only?: string[]
  ): Promise<{ restored: number; renamed: string[]; unavailable: string[] }> => {
    let restored = 0
    const keep: TrashItem[] = []
    for (const t of trash.list()) {
      if (!ids.includes(t.id)) {
        keep.push(t)
        continue
      }
      restored++
      const back = t.entries.filter(
        (e) => !only || (e.kind === 'image' && only.includes(e.record.id))
      )
      for (const e of back)
        if (e.kind === 'image') g.images.push(e.record as Asset)
        else if (e.kind === 'collection') g.collections.push(e.record as Collection)
      const rest = t.entries.filter((e) => !back.includes(e))
      if (rest.length)
        keep.push({
          ...t,
          entries: rest,
          label:
            rest.length === 1
              ? `Image “${(rest[0].record as Asset).name}”`
              : `${rest.length} images`
        })
    }
    trash.set(keep)
    changed()
    return { restored, renamed: [], unavailable: [] }
  }
  return {
    changed,
    restoreItems,
    trashImages: async (ids) => {
      log('trashImages', ids)
      const list = g.images.filter((a) => ids.includes(a.id))
      g.images = g.images.filter((a) => !ids.includes(a.id))
      const item: TrashItem = {
        id: `t-g${++n}`,
        entries: list.map((record) => ({ kind: 'image' as const, record })),
        files: list.map((a) => ({ from: a.path, to: `${a.path}.trash`, bytes: a.bytes ?? 0 })),
        label: list.length === 1 ? `Image “${list[0].name}”` : `${list.length} images`,
        trashedAt: Date.now()
      }
      trash.add(item)
      changed()
      return [item]
    },
    trashCollection: async (id) => {
      log('trashCollection', id)
      const c = g.collections.find((x) => x.id === id)!
      g.collections = g.collections.filter((x) => x.id !== id)
      const item: TrashItem = {
        id: `t-g${++n}`,
        entries: [{ kind: 'collection', record: c }],
        files: [],
        label: `Collection “${c.name}”`,
        trashedAt: Date.now()
      }
      trash.add(item)
      changed()
      return item
    },
    restoreImage: async (id) => {
      log('restoreImage', id)
      const t = trash.list().find((i) => i.entries.some((e) => e.record.id === id))
      return t ? restoreItems([t.id], [id]) : { restored: 0, renamed: [], unavailable: [] }
    },
    renameEffect: async (id) => {
      log('renameEffect', id)
      if (g.renameEffectError) throw new Error(g.renameEffectError)
      return g.renameEffect ?? 'file'
    },
    renameImage: async (id, name) => {
      log('renameImage', id, name)
      const hold = g.renameHold
      if (hold) await new Promise<void>((r) => hold.push(r))
      if (g.renameBusy)
        throw new Error(
          '“fox.png” is open in another app. Close it there and try again. Nothing was renamed.'
        )
      const a = g.images.find((x) => x.id === id)!
      const dir = a.path.slice(0, a.path.lastIndexOf('\\') + 1)
      const fileName = `${name}.${a.format}`
      put({ ...a, name, path: dir + fileName })
      changed()
      return { asset: g.images.find((x) => x.id === id)!, fileName }
    },
    locatePick: async (id) => {
      log('locatePick', id)
      return {
        token: 'tok-locate',
        match: 'different' as const,
        found: { format: 'png', width: 1024, height: 1536, bytes: 1000 },
        inside: false,
        name: 'harbor.png'
      }
    },
    locate: async (id, token) => {
      log('locate', id, token)
      delete g.files[id]
      changed()
      const a = g.images.find((x) => x.id === id)!
      return {
        asset: a,
        copied: true,
        others: [{ id: 'img-8', name: 'night sky', token: 'tok-other' }]
      }
    },
    locateOthers: async (list) => {
      log('locateOthers', list)
      return list.length
    },
    scanLibrary: async () => {
      log('scanLibrary')
      return {
        token: 'tok-scan',
        files: [
          { id: '1', name: 'dropped.png', bytes: 2048, sidecar: false },
          { id: '2', name: 'old\\cat.png', bytes: 4096, sidecar: true }
        ],
        more: 0
      }
    },
    exportPreview: async (ids, o) => {
      log('exportPreview', ids, o)
      const list = g.images.filter((a) => ids.includes(a.id))
      const meta = (a: Asset) => ({
        app: 'Image Studio',
        ...(o.fields.includes('prompt') && a.prompt ? { prompt: a.prompt } : {}),
        ...(o.fields.includes('cost') && a.cost ? { costUsd: a.cost.usd } : {})
      })
      return {
        count: list.length,
        missing: 0,
        more: 0,
        items: list.map((a) => ({
          id: a.id,
          name: a.name,
          fileName: `${a.name}.png`,
          metadataAs: o.metadata,
          metadata:
            o.metadata === 'none'
              ? null
              : o.metadata === 'sidecar'
                ? `${JSON.stringify(meta(a), null, 2)}\n`
                : JSON.stringify(meta(a)),
          carried: ['ICC profile: sRGB'],
          locationRemoved: o.removeLocation && a.id === 'img-1' ? ['GPS location (EXIF)'] : [],
          bytes: a.bytes ?? 0
        }))
      }
    },
    exportImages: async (ids, o) => {
      log('exportImages', ids, o)
      return { written: ids.length, skipped: [], folder: 'C:\\Users\\alex\\Pictures\\Export' }
    },
    importFiles: async (token, ids) => {
      log('importFiles', token, ids)
      return ids.length
    },
    queryGallery: async (q) =>
      runQuery(
        {
          assets: g.images,
          sessions: new Map(sessions().map((s) => [s.id, s])),
          projects: new Map(projects().map((p) => [p.id, p])),
          collections: collections(),
          fileState: (id) => g.files[id] ?? 'ok'
        },
        q
      ),
    searchImages: async (q) => searchImages(g.images, q),
    imageDetail: async (id): Promise<ImageDetail | null> => {
      const asset = g.images.find((a) => a.id === id)
      if (!asset) return null
      const s = sessions().find((x) => x.id === asset.sessionId)
      const p = projects().find((x) => x.id === s?.projectId)
      return {
        asset,
        file: g.files[id] ?? 'ok',
        ...(asset.sessionId
          ? {
              session: {
                id: asset.sessionId,
                title: s?.title ?? null,
                messageId: asset.messageId ?? null
              }
            }
          : {}),
        ...(p ? { project: { id: p.id, name: p.name } } : {}),
        collections: g.collections
          .filter((c) => asset.collectionIds?.includes(c.id))
          .map((c) => ({ id: c.id, name: c.name })),
        children: g.images.filter((a) => isGalleryAsset(a) && parentOf(a) === id).length
      }
    },
    updateImages: async (ids, patch) => {
      log('updateImages', ids, patch)
      let n = 0
      for (const id of ids) {
        const a = g.images.find((x) => x.id === id)
        if (!a) continue
        const next: Asset = { ...a }
        if (patch.favorite !== undefined) next.favorite = patch.favorite
        if (patch.rating !== undefined) {
          if (patch.rating === null) delete next.rating
          else next.rating = patch.rating
        }
        if (patch.setTags || patch.addTags || patch.removeTags) {
          const rm = new Set((patch.removeTags ?? []).map((t) => cleanTag(t).toLowerCase()))
          next.tags = uniqueTags([
            ...(patch.setTags ?? a.tags ?? []),
            ...(patch.addTags ?? [])
          ]).filter((t) => !rm.has(t.toLowerCase()))
        }
        if (patch.addCollections || patch.removeCollections) {
          const rm = new Set(patch.removeCollections ?? [])
          next.collectionIds = [
            ...new Set([...(a.collectionIds ?? []), ...(patch.addCollections ?? [])])
          ].filter((c) => !rm.has(c))
        }
        put(next)
        n++
      }
      changed()
      return n
    },
    listTags: async () => {
      const m = new Map<string, number>()
      for (const a of g.images) for (const t of a.tags ?? []) m.set(t, (m.get(t) ?? 0) + 1)
      return [...m.entries()].map(([tag, count]) => ({ tag, count }))
    },
    renameTag: async (from, to) => {
      log('renameTag', from, to)
      let n = 0
      for (const a of g.images)
        if (a.tags?.includes(from)) {
          put({ ...a, tags: uniqueTags(a.tags.map((t) => (t === from ? to : t))) })
          n++
        }
      changed()
      return n
    },
    removeTag: async (tag) => {
      log('removeTag', tag)
      let n = 0
      for (const a of g.images)
        if (a.tags?.includes(tag)) {
          put({ ...a, tags: a.tags.filter((t) => t !== tag) })
          n++
        }
      changed()
      return n
    },
    checkFiles: async () => {
      log('checkFiles')
      return Object.values(g.files).filter((s) => s !== 'ok').length
    },
    checkFile: async (id) => g.files[id] ?? 'ok',
    clearThumbnails: async () => {
      log('clearThumbnails')
      return 0
    },
    listCollections: async () => collections(),
    createCollection: async (name) => {
      log('createCollection', name)
      const c: Collection = {
        id: `c-${g.collections.length + 1}`,
        name,
        order: g.collections.length + 1,
        createdAt: Date.now(),
        updatedAt: Date.now()
      }
      g.collections.push(c)
      changed()
      return c
    },
    renameCollection: async (id, name) => {
      log('renameCollection', id, name)
      const c = g.collections.find((x) => x.id === id)!
      c.name = name
      changed()
      return c
    },
    reorderCollections: async (ids) => {
      log('reorderCollections', ids)
      ids.forEach((id, i) => {
        const c = g.collections.find((x) => x.id === id)
        if (c) c.order = i + 1
      })
      changed()
      return collections()
    },
    onGalleryChanged: (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    }
  }
}
