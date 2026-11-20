// The gallery (Phase 4) in the main process: queries over the records (see
// query.ts), the detail of one image, and the changes you make to images'
// records (favorites, ratings, tags, collections). Nothing here touches a
// file; renaming, Locate…, import and export are in files.ts.

import { randomUUID } from 'node:crypto'
import type { Asset, Collection } from '@shared/entities'
import {
  cleanTag,
  isGalleryAsset,
  uniqueTags,
  type FileState,
  type GalleryQuery,
  type GalleryResult,
  type ImageHit
} from '@shared/gallery'
import type { ImageDetail, ImagePatch } from '@shared/api'
import { parentOf } from '../edits/lineage'
import type { Database } from '../services/db'
import { runQuery, searchImages } from './query'

export interface GalleryDeps {
  db: Database
}

/** The most collections (a guard against runaway data). */
export const MAX_COLLECTIONS = 500

export class GalleryService {
  /** Files found missing or offline (absent: fine, or not checked yet). */
  private states = new Map<string, Exclude<FileState, 'ok'>>()
  private listeners = new Set<() => void>()
  private timer: NodeJS.Timeout | undefined

  constructor(private readonly d: GalleryDeps) {
    const changed = (): void => this.changed()
    d.db.assets.onChange(changed)
    d.db.collections.onChange(changed)
    d.db.sessions.onChange(changed)
    d.db.projects.onChange(changed)
  }

  /** Something the gallery shows changed (told at most every 150 ms). */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private changed(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      for (const l of this.listeners) l()
    }, 150)
    this.timer.unref?.()
  }

  fileState(id: string): FileState {
    return this.states.get(id) ?? 'ok'
  }

  /** Record what a file check found (the gallery's badges and the Missing filter). */
  setFileState(id: string, state: FileState): void {
    const before = this.fileState(id)
    if (state === 'ok') this.states.delete(id)
    else this.states.set(id, state)
    if (before !== state) this.changed()
  }

  query(q: GalleryQuery): GalleryResult {
    const { db } = this.d
    return runQuery(
      {
        assets: db.assets.list(),
        sessions: new Map(db.sessions.list().map((s) => [s.id, s])),
        projects: new Map(db.projects.list().map((p) => [p.id, p])),
        collections: this.collections(),
        fileState: (id) => this.fileState(id)
      },
      q
    )
  }

  search(q: string, limit = 8): ImageHit[] {
    return searchImages(this.d.db.assets.list(), q, limit)
  }

  detail(id: string): ImageDetail | null {
    const { db } = this.d
    const asset = db.assets.get(id)
    if (!asset) return null
    const session = asset.sessionId ? db.sessions.get(asset.sessionId) : undefined
    const project = session?.projectId ? db.projects.get(session.projectId) : undefined
    const names = new Map(this.collections().map((c) => [c.id, c.name]))
    let children = 0
    for (const a of db.assets.list()) if (isGalleryAsset(a) && parentOf(a) === id) children++
    return {
      asset,
      file: this.fileState(id),
      ...(asset.sessionId
        ? {
            session: session
              ? { id: session.id, title: session.title, messageId: asset.messageId ?? null }
              : { id: asset.sessionId, title: null, messageId: asset.messageId ?? null }
          }
        : {}),
      ...(project ? { project: { id: project.id, name: project.name } } : {}),
      collections: (asset.collectionIds ?? [])
        .filter((c) => names.has(c))
        .map((c) => ({ id: c, name: names.get(c)! })),
      children
    }
  }

  /** Change several images' records at once (one save). Returns how many changed. */
  update(ids: readonly string[], patch: ImagePatch): number {
    const { db } = this.d
    const known = new Set(this.collections().map((c) => c.id))
    const changed: Asset[] = []
    for (const id of ids) {
      const a = db.assets.get(id)
      if (!a || !isGalleryAsset(a)) continue
      const next: Asset = { ...a }
      if (patch.favorite !== undefined) next.favorite = patch.favorite
      if (patch.rating !== undefined) {
        if (patch.rating === null) delete next.rating
        else next.rating = patch.rating
      }
      if (patch.setTags || patch.addTags || patch.removeTags) {
        const remove = new Set((patch.removeTags ?? []).map((t) => cleanTag(t).toLowerCase()))
        const base = patch.setTags ?? a.tags ?? []
        const tags = uniqueTags([...base, ...(patch.addTags ?? [])]).filter(
          (t) => !remove.has(t.toLowerCase())
        )
        if (tags.length) next.tags = tags.slice(0, 100)
        else delete next.tags
      }
      if (patch.addCollections || patch.removeCollections) {
        const remove = new Set(patch.removeCollections ?? [])
        const list = [
          ...new Set([
            ...(a.collectionIds ?? []),
            ...(patch.addCollections ?? []).filter((c) => known.has(c))
          ])
        ].filter((c) => !remove.has(c))
        if (list.length) next.collectionIds = list
        else delete next.collectionIds
      }
      if (JSON.stringify(next) !== JSON.stringify(a)) changed.push(next)
    }
    db.assets.putMany(changed)
    return changed.length
  }

  /** Every tag in use, with how many images have it (case-insensitive; the most used spelling). */
  tags(): { tag: string; count: number }[] {
    const by = new Map<string, Map<string, number>>()
    for (const a of this.d.db.assets.list()) {
      if (!isGalleryAsset(a)) continue
      for (const t of a.tags ?? []) {
        const k = t.toLowerCase()
        const spellings = by.get(k) ?? new Map<string, number>()
        spellings.set(t, (spellings.get(t) ?? 0) + 1)
        by.set(k, spellings)
      }
    }
    return [...by.values()]
      .map((sp) => {
        const sorted = [...sp.entries()].sort((x, y) => y[1] - x[1])
        return { tag: sorted[0][0], count: sorted.reduce((n, [, c]) => n + c, 0) }
      })
      .sort((x, y) => y.count - x.count || x.tag.localeCompare(y.tag))
  }

  /** Rename a tag on every image (into an existing one: they merge). Your files are not touched. */
  renameTag(from: string, to: string): number {
    const f = cleanTag(from).toLowerCase()
    const t = cleanTag(to)
    if (!f || !t) throw new Error('A tag needs a name.')
    const changed: Asset[] = []
    for (const a of this.d.db.assets.list()) {
      if (!a.tags?.some((x) => x.toLowerCase() === f)) continue
      changed.push({
        ...a,
        tags: uniqueTags(a.tags.map((x) => (x.toLowerCase() === f ? t : x)))
      })
    }
    this.d.db.assets.putMany(changed)
    return changed.length
  }

  /** Take a tag off every image. */
  removeTag(tag: string): number {
    const f = cleanTag(tag).toLowerCase()
    const changed: Asset[] = []
    for (const a of this.d.db.assets.list()) {
      if (!a.tags?.some((x) => x.toLowerCase() === f)) continue
      const tags = a.tags.filter((x) => x.toLowerCase() !== f)
      const next: Asset = { ...a, tags }
      if (!tags.length) delete next.tags
      changed.push(next)
    }
    this.d.db.assets.putMany(changed)
    return changed.length
  }

  // ─── Collections ───

  collections(): Collection[] {
    return this.d.db.collections
      .list()
      .sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
  }

  createCollection(name: string, now = Date.now()): Collection {
    const n = name.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!n) throw new Error('A collection needs a name.')
    const list = this.collections()
    if (list.length >= MAX_COLLECTIONS)
      throw new Error('That’s as many collections as the app keeps.')
    const c: Collection = {
      id: randomUUID(),
      name: n,
      order: (list.at(-1)?.order ?? 0) + 1,
      createdAt: now,
      updatedAt: now
    }
    this.d.db.collections.put(c)
    return c
  }

  renameCollection(id: string, name: string): Collection {
    const c = this.d.db.collections.get(id)
    if (!c) throw new Error('That collection isn’t there any more.')
    const n = name.replace(/\s+/g, ' ').trim().slice(0, 80)
    if (!n) throw new Error('A collection needs a name.')
    const next = { ...c, name: n, updatedAt: Date.now() }
    this.d.db.collections.put(next)
    return next
  }

  /** New order (ids first to last; any not listed keep their place after them). */
  reorderCollections(ids: readonly string[]): Collection[] {
    const list = this.collections()
    const pos = new Map(ids.map((id, i) => [id, i]))
    const sorted = [...list].sort(
      (a, b) => (pos.get(a.id) ?? 1e9 + a.order) - (pos.get(b.id) ?? 1e9 + b.order)
    )
    this.d.db.collections.putMany(sorted.map((c, i) => ({ ...c, order: i + 1 })))
    return this.collections()
  }
}
