// The gallery's search and filters (Phase 4), from the records alone: no
// file is opened. Each record's searchable text and facet values are worked
// out once and kept while the record is unchanged (records are replaced, not
// changed in place, so a WeakMap keyed by the record object stays right).
//
// Facet counts: each value is counted with every *other* filter applied, so a
// chip says how many images picking it would show. Each item gets a bit mask
// of the filters it fails; it counts for a facet when no other bit is set.

import type { Asset, Collection, Project, Session } from '@shared/entities'
import {
  addonOf,
  foldText,
  isGalleryAsset,
  originOf,
  searchTerms,
  shapeOf,
  type FacetKey,
  type Facets,
  type FileState,
  type GalleryCard,
  type GalleryQuery,
  type GalleryResult,
  type ImageHit,
  type Origin,
  type Shape
} from '@shared/gallery'
import { svgStaysStill } from '@shared/gallery'
import { parentOf } from '../edits/lineage'

export interface IndexSource {
  assets: readonly Asset[]
  sessions: ReadonlyMap<string, Session>
  projects: ReadonlyMap<string, Project>
  collections: readonly Collection[]
  fileState: (id: string) => FileState
}

interface Entry {
  text: string
  origin: Origin
  provider: string
  model: string
  shape: Shape | null
  size: string
  tags: string[]
  tagsLower: string[]
  media: 'image' | 'video' | 'audio' | 'document'
  addon: string | null
  version: string
  modelId: string
  prompt: string
}

const cache = new WeakMap<Asset, Entry>()

/** A short, stable hash (FNV-1a) for cache keys. */
export function shortHash(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

/** One line, at most 120 characters. */
function shortLine(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > 120 ? `${t.slice(0, 119)}…` : t
}

function entryOf(a: Asset): Entry {
  const hit = cache.get(a)
  if (hit) return hit
  const tags = a.tags ?? []
  const ref = a.imageRef ?? (a.imageModel ? { provider: 'openai', model: a.imageModel } : null)
  const e: Entry = {
    text: foldText(
      [a.name, a.prompt, a.revisedPrompt, a.originalName, ref?.model, ...tags]
        .filter(Boolean)
        .join('\n')
    ),
    origin: originOf(a),
    provider: ref?.provider ?? '',
    model: ref ? `${ref.provider}:${ref.model}` : '',
    shape: shapeOf(a.width, a.height),
    size: a.width && a.height ? `${a.width}x${a.height}` : '',
    tags,
    tagsLower: tags.map((t) => t.toLowerCase()),
    media: a.media ?? 'image',
    addon: addonOf(a),
    version: shortHash(`${a.path}|${a.bytes ?? ''}|${a.sha256 ?? ''}`),
    modelId: ref?.model ?? '',
    prompt: shortLine(a.revisedPrompt ?? a.prompt ?? '')
  }
  cache.set(a, e)
  return e
}

// One bit per filter.
const B = {
  origins: 1 << 0,
  projectIds: 1 << 1,
  sessionIds: 1 << 2,
  date: 1 << 3,
  providers: 1 << 4,
  models: 1 << 5,
  favorites: 1 << 6,
  rating: 1 << 7,
  tags: 1 << 8,
  collectionIds: 1 << 9,
  shapes: 1 << 10,
  sizes: 1 << 11,
  hasEdits: 1 << 12,
  missing: 1 << 13,
  media: 1 << 14,
  addons: 1 << 15,
  search: 1 << 16,
  animated: 1 << 17
} as const

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })

/** The project an image is in (through its chat; '' for none or a chat in the Trash). */
function projectOf(a: Asset, src: IndexSource): string {
  const s = a.sessionId ? src.sessions.get(a.sessionId) : undefined
  return s?.projectId ?? ''
}

export function runQuery(src: IndexSource, q: GalleryQuery): GalleryResult {
  const t0 = performance.now()
  const f = q.filters ?? {}
  const items = src.assets.filter(isGalleryAsset)
  const terms = searchTerms(q.search ?? '')
  // Collections whose names match each term (an image in one matches it too).
  const byTerm = terms.map(
    (t) => new Set(src.collections.filter((c) => foldText(c.name).includes(t)).map((c) => c.id))
  )
  const parents = new Set<string>()
  for (const a of items) {
    const p = parentOf(a)
    if (p && p !== a.id) parents.add(p)
  }
  const set = <T>(v?: readonly T[]): Set<T> | null => (v && v.length ? new Set(v) : null)
  const origins = set(f.origins)
  const projects = set(f.projectIds)
  const sessions = set(f.sessionIds)
  const providers = set(f.providers)
  const models = set(f.models)
  const tags = f.tags?.length ? f.tags.map((t) => t.toLowerCase()) : null
  const collections = set(f.collectionIds)
  const shapes = set(f.shapes)
  const sizes = set(f.sizes)
  const media = set(f.media)
  const addons = set(f.addons)

  const facets: Facets = {
    origins: {},
    projectIds: {},
    sessionIds: {},
    providers: {},
    models: {},
    tags: {},
    collectionIds: {},
    shapes: {},
    sizes: {},
    media: {},
    addons: {},
    favorites: 0,
    hasEdits: 0,
    missing: 0,
    animated: 0
  }
  const bump = (k: FacetKey, v: string): void => {
    facets[k][v] = (facets[k][v] ?? 0) + 1
  }
  const shown: Asset[] = []
  const states = new Map<string, FileState>()
  let total = 0

  for (const a of items) {
    const e = entryOf(a)
    const project = projectOf(a, src)
    const state = src.fileState(a.id)
    states.set(a.id, state)
    const inCollections = a.collectionIds ?? []
    let fail = 0
    // Audio files you added (Phase 9b) and files to discuss (Phase 11) are
    // only ever under Uploads, never in All.
    if (
      origins
        ? !origins.has(e.origin)
        : e.origin === 'upload' &&
          (!f.includeUploads || e.media === 'audio' || e.media === 'document')
    )
      fail |= B.origins
    if (projects && !projects.has(project)) fail |= B.projectIds
    if (sessions && !sessions.has(a.sessionId ?? '')) fail |= B.sessionIds
    if (
      (f.from !== undefined && a.createdAt < f.from) ||
      (f.to !== undefined && a.createdAt >= f.to)
    )
      fail |= B.date
    if (providers && !providers.has(e.provider)) fail |= B.providers
    if (models && !models.has(e.model)) fail |= B.models
    if (f.favorites && !a.favorite) fail |= B.favorites
    if (f.minRating && (a.rating ?? 0) < f.minRating) fail |= B.rating
    if (tags) {
      const ok =
        f.tagMode === 'all'
          ? tags.every((t) => e.tagsLower.includes(t))
          : tags.some((t) => e.tagsLower.includes(t))
      if (!ok) fail |= B.tags
    }
    if (collections && !inCollections.some((c) => collections.has(c))) fail |= B.collectionIds
    if (shapes && !(e.shape && shapes.has(e.shape))) fail |= B.shapes
    if (sizes && !sizes.has(e.size)) fail |= B.sizes
    if (f.hasEdits && !parents.has(a.id)) fail |= B.hasEdits
    if (f.missing && state === 'ok') fail |= B.missing
    if (media && !media.has(e.media)) fail |= B.media
    const moving = !!a.animated || e.media === 'video'
    if (f.animated && !moving) fail |= B.animated
    if (addons && !(e.addon && addons.has(e.addon))) fail |= B.addons
    if (
      terms.length &&
      !terms.every((t, i) => e.text.includes(t) || inCollections.some((c) => byTerm[i].has(c)))
    )
      fail |= B.search

    if (!(fail & B.origins)) total++
    if (fail === 0) shown.push(a)
    // Facets: counted when nothing but the facet's own filter fails.
    const only = (bit: number): boolean => (fail & ~bit) === 0
    if (only(B.origins)) bump('origins', e.origin)
    if (only(B.projectIds)) bump('projectIds', project)
    if (only(B.sessionIds) && a.sessionId) bump('sessionIds', a.sessionId)
    if (only(B.providers) && e.provider) bump('providers', e.provider)
    if (only(B.models) && e.model) bump('models', e.model)
    if (only(B.tags)) for (const t of e.tags) bump('tags', t)
    if (only(B.collectionIds)) for (const c of inCollections) bump('collectionIds', c)
    if (only(B.shapes) && e.shape) bump('shapes', e.shape)
    if (only(B.sizes) && e.size) bump('sizes', e.size)
    if (only(B.media)) bump('media', e.media)
    if (only(B.addons) && e.addon) bump('addons', e.addon)
    if (only(B.favorites) && a.favorite) facets.favorites++
    if (only(B.hasEdits) && parents.has(a.id)) facets.hasEdits++
    if (only(B.missing) && state !== 'ok') facets.missing++
    if (only(B.animated) && moving) facets.animated++
  }

  const sort = q.sort ?? 'newest'
  const byNewest = (x: Asset, y: Asset): number => y.createdAt - x.createdAt
  shown.sort(
    sort === 'oldest'
      ? (x, y) => x.createdAt - y.createdAt
      : sort === 'name'
        ? (x, y) => collator.compare(x.name, y.name) || byNewest(x, y)
        : sort === 'cost'
          ? (x, y) => (y.costUsd ?? -1) - (x.costUsd ?? -1) || byNewest(x, y)
          : sort === 'rating'
            ? (x, y) => (y.rating ?? 0) - (x.rating ?? 0) || byNewest(x, y)
            : byNewest
  )

  // Plain assignments, not `...(x ? {…} : {})`: no throwaway objects per
  // card (20,000 cards made ~200,000 of them on every query).
  const cards = shown.map((a): GalleryCard => {
    const e = entryOf(a)
    const c: GalleryCard = {
      id: a.id,
      name: a.name,
      format: a.format,
      media: e.media,
      favorite: !!a.favorite,
      createdAt: a.createdAt,
      origin: e.origin,
      file: states.get(a.id) ?? 'ok',
      version: e.version
    }
    if (a.width) c.width = a.width
    if (a.height) c.height = a.height
    if (a.durationMs) c.durationMs = a.durationMs
    if (a.animated) c.animated = true
    if (svgStaysStill(a)) c.svgStill = true
    if (a.rating) c.rating = a.rating
    if (a.costUsd !== undefined) c.costUsd = a.costUsd
    if (e.modelId) c.model = e.modelId
    if (e.prompt) c.prompt = e.prompt
    if (a.pending) c.pending = true
    return c
  })

  const labels: Record<string, string> = {}
  for (const id of Object.keys(facets.projectIds))
    labels[`project:${id}`] = id ? (src.projects.get(id)?.name ?? 'Project in Trash') : 'No project'
  for (const id of Object.keys(facets.sessionIds))
    labels[`session:${id}`] = src.sessions.get(id)?.title ?? 'Chat in Trash'
  for (const c of src.collections) labels[`collection:${c.id}`] = c.name

  return {
    cards,
    total,
    facets,
    labels,
    tookMs: Math.round((performance.now() - t0) * 10) / 10
  }
}

/** The command palette's image search: best matches first (name, then prompt), newest first within each. */
export function searchImages(assets: readonly Asset[], query: string, limit = 8): ImageHit[] {
  const terms = searchTerms(query)
  if (!terms.length) return []
  const scored: { a: Asset; score: number }[] = []
  for (const a of assets) {
    if (!isGalleryAsset(a)) continue
    const e = entryOf(a)
    if (!terms.every((t) => e.text.includes(t))) continue
    const name = foldText(a.name)
    scored.push({ a, score: terms.every((t) => name.includes(t)) ? 2 : 1 })
  }
  scored.sort((x, y) => y.score - x.score || y.a.createdAt - x.a.createdAt)
  return scored.slice(0, limit).map(({ a }) => {
    const p = (a.revisedPrompt ?? a.prompt ?? '').replace(/\s+/g, ' ').trim()
    return {
      id: a.id,
      name: a.name,
      ...(p ? { snippet: p.length > 90 ? `${p.slice(0, 89)}…` : p } : {}),
      createdAt: a.createdAt,
      origin: originOf(a)
    }
  })
}
