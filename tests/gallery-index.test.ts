// The gallery's index (Phase 4): origins worked out from the records, what's
// left out, every filter, search (accents, phrases, collection names),
// sorting, facet counts (each with the other filters applied), the palette's
// image search, and the records' changes (favorites, ratings, tags,
// collections). No file is opened anywhere here.

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Asset, Collection, Project, Session } from '../src/shared/entities'
import {
  isGalleryAsset,
  originLabel,
  originOf,
  searchTerms,
  uniqueTags,
  type FileState,
  type GalleryQuery
} from '../src/shared/gallery'
import { runQuery, searchImages } from '../src/main/gallery/query'
import { GalleryService } from '../src/main/gallery/service'
import { Database } from '../src/main/services/db'
import { loadSettings } from '../src/shared/settings-schema'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { makeTemp, removeTemp } from './helpers'

const T = Date.UTC(2026, 10, 19, 12)
const H = 3_600_000

const projects: Project[] = [{ id: 'p1', name: 'Brand kit', order: 0, createdAt: T, updatedAt: T }]
const sessions: Session[] = [
  { id: 's1', title: 'Mascot', projectId: 'p1', createdAt: T, updatedAt: T, messageCount: 2 },
  { id: 's2', title: 'Loose', projectId: null, createdAt: T, updatedAt: T, messageCount: 2 }
]
const collections: Collection[] = [
  { id: 'c1', name: 'Café picks', order: 1, createdAt: T, updatedAt: T }
]

function img(id: string, over: Partial<Asset> = {}): Asset {
  return {
    id,
    path: `C:\\lib\\${id}.png`,
    name: id,
    width: 1024,
    height: 1024,
    format: 'png',
    imageRef: { provider: 'openai', model: 'gpt-image-2.6-sunburst' },
    imageModel: 'gpt-image-2.6-sunburst',
    sessionId: 's1',
    createdAt: T,
    ...over
  }
}

const assets: Asset[] = [
  img('a', {
    name: 'Red fox',
    prompt: 'a red fox in snow',
    favorite: true,
    rating: 4,
    tags: ['Fox']
  }),
  img('b', {
    name: 'Red fox at night',
    lineage: { kind: 'mask', parentId: 'a', inputIds: ['a'] },
    parentId: 'a',
    createdAt: T + H,
    tags: ['fox', 'night'],
    collectionIds: ['c1']
  }),
  img('c', {
    name: 'Holiday',
    source: 'upload',
    sessionId: 's2',
    width: 3000,
    height: 2000,
    createdAt: T - H
  }),
  img('d', {
    name: 'Chart',
    source: 'tool',
    tool: { name: 'run_python', source: { kind: 'hosted', addonId: 'sandbox' } },
    imageRef: { provider: 'fakeco', model: 'img-1' },
    createdAt: T + 2 * H,
    height: 1536,
    costUsd: 0.5
  }),
  img('e', { name: 'Crème brûlée', source: 'imported', sessionId: null, createdAt: T - 2 * H }),
  img('f', { name: 'Regen', lineage: { kind: 'regenerate', parentId: 'a', inputIds: [] } }),
  // Never gallery items:
  img('m', { source: 'mask', layerFor: 'a' }),
  img('x', { derivedFrom: { assetId: 'c', changes: ['no-location'] } })
]

const files: Record<string, FileState> = { e: 'missing' }

function q(query: GalleryQuery, list = assets) {
  return runQuery(
    {
      assets: list,
      sessions: new Map(sessions.map((s) => [s.id, s])),
      projects: new Map(projects.map((p) => [p.id, p])),
      collections,
      fileState: (id) => files[id] ?? 'ok'
    },
    query
  )
}
const ids = (r: ReturnType<typeof q>) => r.cards.map((c) => c.id)

describe('origin (worked out, never stored)', () => {
  it('generated, edit (from the lineage), upload, tool output, imported', () => {
    const by = Object.fromEntries(assets.map((a) => [a.id, originOf(a)]))
    expect(by).toMatchObject({
      a: 'generated',
      b: 'edit',
      c: 'upload',
      d: 'tool',
      e: 'imported',
      f: 'generated'
    })
    expect(originLabel(assets[1])).toBe('Masked edit')
    expect(originLabel(assets[3])).toBe('Tool output · sandbox')
  })
  it('layers and the copies made to send are not gallery items', () => {
    expect(assets.filter(isGalleryAsset).map((a) => a.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })
})

describe('query', () => {
  it('All leaves uploads out unless asked; the Uploaded filter shows them', () => {
    expect(ids(q({}))).toEqual(['d', 'b', 'a', 'f', 'e'])
    expect(ids(q({ filters: { includeUploads: true } }))).toContain('c')
    expect(ids(q({ filters: { origins: ['upload'] } }))).toEqual(['c'])
    // All: uploads aren't counted unless they're shown.
    expect(q({}).total).toBe(5)
    expect(q({ filters: { includeUploads: true } }).total).toBe(6)
  })
  it('search: every word, accents folded, phrases, tags, collection names', () => {
    expect(ids(q({ search: 'red fox' }))).toEqual(['b', 'a'])
    expect(ids(q({ search: '"fox at"' }))).toEqual(['b'])
    expect(ids(q({ search: 'creme brulee' }))).toEqual(['e'])
    expect(ids(q({ search: 'night' }))).toEqual(['b'])
    expect(ids(q({ search: 'cafe' }))).toEqual(['b'])
    expect(searchTerms('  "a b"  c ')).toEqual(['a b', 'c'])
  })
  it('each filter', () => {
    const all = { includeUploads: true }
    expect(ids(q({ filters: { ...all, projectIds: ['p1'] } }))).toEqual(['d', 'b', 'a', 'f'])
    expect(ids(q({ filters: { ...all, projectIds: [''] } }))).toEqual(['c', 'e'])
    expect(ids(q({ filters: { ...all, sessionIds: ['s2'] } }))).toEqual(['c'])
    expect(ids(q({ filters: { from: T, to: T + H } }))).toEqual(['a', 'f'])
    expect(ids(q({ filters: { providers: ['fakeco'] } }))).toEqual(['d'])
    expect(ids(q({ filters: { models: ['fakeco:img-1'] } }))).toEqual(['d'])
    expect(ids(q({ filters: { favorites: true } }))).toEqual(['a'])
    expect(ids(q({ filters: { minRating: 3 } }))).toEqual(['a'])
    expect(ids(q({ filters: { tags: ['FOX'] } }))).toEqual(['b', 'a'])
    expect(ids(q({ filters: { tags: ['fox', 'night'], tagMode: 'all' } }))).toEqual(['b'])
    expect(ids(q({ filters: { collectionIds: ['c1'] } }))).toEqual(['b'])
    expect(ids(q({ filters: { ...all, shapes: ['landscape'] } }))).toEqual(['c'])
    expect(ids(q({ filters: { shapes: ['portrait'] } }))).toEqual(['d'])
    expect(ids(q({ filters: { sizes: ['1024x1536'] } }))).toEqual(['d'])
    expect(ids(q({ filters: { hasEdits: true } }))).toEqual(['a'])
    expect(ids(q({ filters: { missing: true } }))).toEqual(['e'])
    expect(ids(q({ filters: { media: ['video'] } }))).toEqual([])
    expect(ids(q({ filters: { addons: ['sandbox'] } }))).toEqual(['d'])
    expect(ids(q({ filters: { origins: ['edit'] } }))).toEqual(['b'])
  })
  it('sorts', () => {
    expect(ids(q({ sort: 'oldest' }))).toEqual(['e', 'a', 'f', 'b', 'd'])
    expect(ids(q({ sort: 'name' }))).toEqual(['d', 'e', 'a', 'b', 'f'])
    expect(ids(q({ sort: 'cost' }))[0]).toBe('d')
    expect(ids(q({ sort: 'rating' }))[0]).toBe('a')
  })
  it('facets count each value with the other filters applied', () => {
    const r = q({ filters: { origins: ['edit'], tags: ['night'] } })
    expect(ids(r)).toEqual(['b'])
    // Origins with the tag filter only: b (edit) has "night".
    expect(r.facets.origins).toEqual({ edit: 1 })
    // Tags with the origin filter only: b's tags.
    expect(r.facets.tags).toEqual({ fox: 1, night: 1 })
    const all = q({})
    expect(all.facets.origins).toMatchObject({ upload: 1, generated: 2, edit: 1 })
    expect(all.facets.favorites).toBe(1)
    expect(all.facets.hasEdits).toBe(1)
    expect(all.facets.missing).toBe(1)
    expect(all.labels['project:p1']).toBe('Brand kit')
    expect(all.labels['project:']).toBe('No project')
  })
  it('cards carry what a tile needs, and the file state', () => {
    const e = q({}).cards.find((c) => c.id === 'e')!
    expect(e).toMatchObject({ origin: 'imported', file: 'missing', media: 'image' })
    expect(e.version).toMatch(/^[a-z0-9]+$/)
  })
  // Correctness at 5,000 records. The limit here only catches big regressions
  // (a busy PC made 50 ms flaky); the 50 ms target is checked by
  // `npm run perf:gallery`, which reports it as a pass or a miss.
  it('5,000 records: right results, no big slowdown', () => {
    const many = Array.from({ length: 5000 }, (_, i) =>
      img(`n${i}`, { prompt: `prompt ${i % 50} fox`, tags: i % 3 ? ['x'] : [], createdAt: T + i })
    )
    q({ search: 'fox' }, many) // warm the per-record cache
    const r = q({ search: 'prompt 7 fox', filters: { tags: ['x'] } }, many)
    expect(r.cards.length).toBeGreaterThan(0)
    // Every hit has the tag, and the warm cache gives the same answer as a cold run.
    const byId = new Map(many.map((a) => [a.id, a]))
    expect(r.cards.every((c) => byId.get(c.id)?.tags?.includes('x'))).toBe(true)
    const cold = q(
      { search: 'prompt 7 fox', filters: { tags: ['x'] } },
      many.map((a) => ({ ...a }))
    )
    expect(r.cards.map((c) => c.id)).toEqual(cold.cards.map((c) => c.id))
    expect(r.tookMs).toBeLessThan(500)
  })
})

describe('the palette’s image search', () => {
  it('name matches first, then prompt matches; never layers', () => {
    const hits = searchImages(assets, 'fox')
    expect(hits.map((h) => h.id)).toEqual(['b', 'a'])
    expect(searchImages(assets, 'snow')[0]).toMatchObject({
      id: 'a',
      snippet: 'a red fox in snow',
      origin: 'generated'
    })
    expect(searchImages(assets, '')).toEqual([])
  })
})

describe('GalleryService (records only)', () => {
  let dir: string
  let db: Database
  let g: GalleryService
  beforeEach(async () => {
    dir = await makeTemp('gallery')
    db = new Database(dir, [dir])
    await db.load()
    db.sessions.putMany(sessions)
    db.projects.putMany(projects)
    db.assets.putMany(assets)
    g = new GalleryService({ db })
  })
  afterEach(async () => {
    await db.flush()
    await removeTemp(dir)
  })

  it('favorites, ratings and tags, several at once; layers never change', () => {
    expect(
      g.update(['a', 'b', 'm'], { favorite: true, rating: 5, addTags: ['  Brand  kit '] })
    ).toBe(2)
    expect(db.assets.get('b')).toMatchObject({ favorite: true, rating: 5 })
    expect(db.assets.get('b')!.tags).toEqual(['fox', 'night', 'Brand kit'])
    expect(db.assets.get('m')!.favorite).toBeUndefined()
    g.update(['a'], { rating: null, removeTags: ['fox'] })
    expect(db.assets.get('a')!.rating).toBeUndefined()
    expect(db.assets.get('a')!.tags).toEqual(['Brand kit'])
    expect(uniqueTags(['A', 'a', ' b '])).toEqual(['A', 'b'])
  })
  it('collections: create, add images (known ones only), rename, reorder', () => {
    const c1 = g.createCollection('  Picks  ')
    const c2 = g.createCollection('Covers')
    expect(c1.name).toBe('Picks')
    g.update(['a'], { addCollections: [c1.id, 'nope'] })
    expect(db.assets.get('a')!.collectionIds).toEqual([c1.id])
    g.renameCollection(c1.id, 'Best')
    expect(g.reorderCollections([c2.id, c1.id]).map((c) => c.name)).toEqual(['Covers', 'Best'])
    expect(() => g.createCollection('   ')).toThrow()
  })
  it('tags: list, rename (merging), remove', () => {
    // Same tag in two spellings: counted together; a tie keeps the first seen.
    expect(g.tags()[0]).toEqual({ tag: 'Fox', count: 2 })
    expect(g.renameTag('night', 'Fox')).toBe(1)
    expect(db.assets.get('b')!.tags).toEqual(['fox'])
    expect(g.removeTag('FOX')).toBe(2)
    expect(db.assets.get('a')!.tags).toBeUndefined()
  })
  it('detail: chat, project, collections, children, file state', () => {
    g.setFileState('a', 'offline')
    const d = g.detail('a')!
    expect(d).toMatchObject({
      file: 'offline',
      session: { id: 's1', title: 'Mascot' },
      project: { id: 'p1', name: 'Brand kit' },
      // The masked edit and the regeneration.
      children: 2
    })
    expect(g.detail('b')!.collections).toEqual([])
  })
  it('collections and changes are saved', async () => {
    g.createCollection('Kept')
    g.update(['a'], { favorite: false })
    await db.flush()
    const again = new Database(dir, [dir])
    await again.load()
    expect(again.collections.list().map((c) => c.name)).toEqual(['Kept'])
    expect(again.assets.get('a')!.favorite).toBe(false)
  })
})

describe('settings', () => {
  it('older settings files get the gallery and export defaults', () => {
    const old = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>
    delete old.gallery
    old.library = { folder: null, namePattern: '{date}_{n}', autoSave: true, metadata: 'none' }
    const s = loadSettings(old)
    expect(s.gallery).toEqual(DEFAULT_SETTINGS.gallery)
    expect(s.library.namePattern).toBe('{date}_{n}')
    expect(s.library.export.fields).toEqual(['prompt', 'revisedPrompt', 'model', 'options', 'date'])
  })
})
