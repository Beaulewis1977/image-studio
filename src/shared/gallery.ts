// The gallery (Phase 4), shared by the main process and the renderer: what
// a gallery item is, where it came from (its origin), the filters, sorts and
// the compact cards a query returns. The index itself runs in the main
// process (src/main/gallery/), from the records alone: no file is opened to
// search or filter.

import { assetSource, type Asset } from './entities'
import { LINEAGE_LABEL, type LineageKind } from './edits'

/**
 * Where an item came from, as the gallery shows it. Worked out from the
 * record (never stored): an edit is a generated image with a lineage.
 */
export type Origin = 'generated' | 'edit' | 'upload' | 'tool' | 'imported'

export const ORIGIN_LABEL: Record<Origin, string> = {
  generated: 'Generated',
  edit: 'Edit',
  upload: 'Uploaded',
  tool: 'Tool output',
  imported: 'Imported'
}

/** Lineage kinds that make an image an edit (a regeneration or "from references" is a new image). */
const EDIT_KINDS = new Set<LineageKind>([
  'edit',
  'mask',
  'markup',
  'variation',
  'background',
  'convert'
])

export function originOf(a: Asset): Origin {
  const s = assetSource(a)
  if (s === 'upload') return 'upload'
  if (s === 'tool') return 'tool'
  if (s === 'imported') return 'imported'
  const kind = a.lineage?.kind
  if (kind && EDIT_KINDS.has(kind) && a.lineage?.parentId) return 'edit'
  return 'generated'
}

/** "Masked edit", "Variation", "Tool output · photoshop"… */
export function originLabel(a: Asset): string {
  const o = originOf(a)
  if (o === 'edit' && a.lineage) return LINEAGE_LABEL[a.lineage.kind]
  if (o === 'tool' && a.tool)
    return a.tool.source.kind === 'app'
      ? `Tool output · ${a.tool.name}`
      : `Tool output · ${a.tool.source.addonId}`
  return ORIGIN_LABEL[o]
}

/**
 * Shown in the gallery: generated images (and edits), uploads, tool outputs
 * and imported files. Not masks or markup layers, and not the copies the app
 * made to send (without location, PNG, smaller).
 */
export function isGalleryAsset(a: Asset): boolean {
  const s = assetSource(a)
  if (s === 'mask' || s === 'markup') return false
  return !a.derivedFrom
}

/** The add-on that made a tool output ('app' for the app's own tools). */
export function addonOf(a: Asset): string | null {
  if (!a.tool) return null
  return a.tool.source.kind === 'app' ? 'app' : a.tool.source.addonId
}

export type Shape = 'square' | 'portrait' | 'landscape'

export function shapeOf(w?: number, h?: number): Shape | null {
  if (!w || !h) return null
  const r = w / h
  if (r > 1.05) return 'landscape'
  if (r < 0.95) return 'portrait'
  return 'square'
}

/** Whether the file is where the record says (checked in the background). */
export type FileState = 'ok' | 'missing' | 'offline'

export interface GalleryFilters {
  /** Origins to show. Absent: everything except uploads (unless includeUploads). */
  origins?: Origin[]
  /** With no origin filter, show uploads too (Settings → Gallery). */
  includeUploads?: boolean
  /** Project ids; `''` stands for "no project". */
  projectIds?: string[]
  sessionIds?: string[]
  /** Created at or after (ms). */
  from?: number
  /** Created before (ms). */
  to?: number
  providers?: string[]
  /** `provider:model`. */
  models?: string[]
  favorites?: boolean
  minRating?: number
  tags?: string[]
  /** Images with any (default) or all of the tags. */
  tagMode?: 'any' | 'all'
  collectionIds?: string[]
  shapes?: Shape[]
  /** `WIDTHxHEIGHT`. */
  sizes?: string[]
  /** Images that have later versions (edits, variations…). */
  hasEdits?: boolean
  /** Only animations: animated GIF, WebP or PNG, and videos (Phase 7). */
  animated?: boolean
  /** Only files that are missing or on a drive that isn't connected. */
  missing?: boolean
  media?: ('image' | 'video' | 'audio' | 'document')[]
  /** Tool outputs by add-on ('app' for the app's own tools). */
  addons?: string[]
}

export type GallerySort = 'newest' | 'oldest' | 'name' | 'cost' | 'rating'

export interface GalleryQuery {
  search?: string
  filters?: GalleryFilters
  sort?: GallerySort
}

/**
 * An SVG that's been checked and doesn't move, so it can be shown itself
 * where nothing may move. One from before 1.14.0 isn't checked until it's
 * first asked for: its still thumbnail shows until then (1.14.0).
 */
export function svgStaysStill(a: Pick<Asset, 'format' | 'animated' | 'svgDrawn'>): boolean {
  return a.format === 'svg' && !!a.svgDrawn && !a.animated
}

/** What a grid tile needs (everything else loads in the detail panel). */
export interface GalleryCard {
  id: string
  name: string
  width?: number
  height?: number
  format: string
  media: 'image' | 'video' | 'audio' | 'document'
  durationMs?: number
  animated?: boolean
  /** An SVG that's been checked and doesn't move: drawn live, sharp at any size (svgStaysStill). */
  svgStill?: boolean
  favorite: boolean
  rating?: number
  createdAt: number
  costUsd?: number
  origin: Origin
  /** The image model's id (the list view). */
  model?: string
  /** The prompt's first line, cut short (the list view). */
  prompt?: string
  file: FileState
  /** Saved in the app's data folder, waiting for the library folder. */
  pending?: boolean
  /** Changes when the file or the record does (the thumbnail's cache key). */
  version: string
}

export type FacetKey =
  | 'origins'
  | 'projectIds'
  | 'sessionIds'
  | 'providers'
  | 'models'
  | 'tags'
  | 'collectionIds'
  | 'shapes'
  | 'sizes'
  | 'media'
  | 'addons'

/** Counts per value, each counted with every other filter applied (so a chip says what picking it gives). */
export type Facets = Record<FacetKey, Record<string, number>> & {
  favorites: number
  hasEdits: number
  missing: number
  animated: number
}

export interface GalleryResult {
  cards: GalleryCard[]
  /** Images before search and filters (the origins asked for; All: everything but uploads unless included). */
  total: number
  facets: Facets
  /** Labels for the facet values that are ids (projects, chats, collections). */
  labels: Record<string, string>
  tookMs: number
}

/** One hit for the command palette. */
export interface ImageHit {
  id: string
  name: string
  /** A short line of its prompt. */
  snippet?: string
  createdAt: number
  origin: Origin
}

/** Lowercase, accents folded: "Café" and "cafe" match. */
export function foldText(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
}

/** Search words; "quoted phrases" stay together. */
export function searchTerms(q: string): string[] {
  const out: string[] = []
  const re = /"([^"]+)"|(\S+)/g
  const text = foldText(q)
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const t = (m[1] ?? m[2] ?? '').trim()
    if (t) out.push(t)
  }
  return out
}

/** A tag as stored: trimmed, inner spaces collapsed, at most 40 characters. */
export function cleanTag(t: string): string {
  return t.replace(/\s+/g, ' ').trim().slice(0, 40)
}

/** Tags without duplicates (case-insensitive; the first spelling wins). */
export function uniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of tags) {
    const c = cleanTag(t)
    const k = c.toLowerCase()
    if (!c || seen.has(k)) continue
    seen.add(k)
    out.push(c)
  }
  return out
}

/** Settings → Gallery. */
export interface GallerySettings {
  view: 'square' | 'fit' | 'list'
  /** Tile size in CSS pixels. */
  size: number
  sort: GallerySort
  /** Show uploaded images in All (otherwise only under the Uploaded filter). */
  includeUploads: boolean
}

export const GALLERY_SIZE = { min: 96, max: 360, step: 8 }

export const DEFAULT_GALLERY_SETTINGS: GallerySettings = {
  view: 'square',
  size: 180,
  sort: 'newest',
  includeUploads: false
}

/** What a field adds to an export's metadata. */
export type ExportField =
  'prompt' | 'revisedPrompt' | 'model' | 'options' | 'date' | 'cost' | 'chat' | 'tags'

export const EXPORT_FIELD_LABEL: Record<ExportField, string> = {
  prompt: 'Prompt',
  revisedPrompt: 'Revised prompt',
  model: 'Provider and model',
  options: 'Options',
  date: 'Date created',
  cost: 'Cost',
  chat: 'Chat and project names',
  tags: 'Tags and rating'
}

export const EXPORT_FIELDS: ExportField[] = [
  'prompt',
  'revisedPrompt',
  'model',
  'options',
  'date',
  'cost',
  'chat',
  'tags'
]

/** On by default: what describes the image. Off: what may say more than you'd want to share. */
export const DEFAULT_EXPORT_FIELDS: ExportField[] = [
  'prompt',
  'revisedPrompt',
  'model',
  'options',
  'date'
]

// ─── File operations (Phase 4: rename, Locate…, import) ───

/**
 * What renaming an image does: `file` renames its file in the library folder
 * too; the others change only the name in the app (`pending`: the file is
 * named by the file name pattern when it moves into the library, with this
 * name only if the pattern uses {title}; `outside`: an upload or a file outside the
 * library; `trash`: an image in the Trash uses the same file); `missing`: it
 * can't be renamed until it's found (Locate…).
 */
export type RenameEffect = 'file' | 'pending' | 'outside' | 'trash' | 'missing'

export interface RenameResult {
  asset: Asset
  /** The file's new name (absent: only the name in the app changed). */
  fileName?: string
  /** Why the file kept its name (an upload or a waiting image is the app's own copy). */
  note?: string
}

export interface LocateCheck {
  /** The one-time token Locate uses (the path stays in the main process). */
  token: string
  /** Same bytes as recorded / looks the same (type and size) / looks different. */
  match: 'same' | 'similar' | 'different'
  found: { format: string; width?: number; height?: number; bytes: number }
  /** Inside a library folder: linked as it is. Outside: copied in. */
  inside: boolean
  name: string
}

export interface LocateResult {
  asset: Asset
  copied: boolean
  /** Other missing images whose file is in the same folder (offered, never linked without your OK). */
  others: { id: string; name: string; token: string }[]
}

export interface ImportScan {
  token: string
  /** `id`: what Import takes back (the paths stay in the main process). `name`: the path in the library. */
  files: { id: string; name: string; bytes: number; sidecar: boolean }[]
  /** More were found than listed. */
  more: number
}

// ─── Export (Phase 4) ───

/** One image in the Export dialog's preview: exactly what will be written. */
export interface ExportItemPreview {
  id: string
  name: string
  /** The copy's file name (a taken name gets a suffix when it's written). */
  fileName: string
  /** Where the metadata goes (PNG text only for PNGs; others get a sidecar). */
  metadataAs: 'none' | 'sidecar' | 'png-text'
  /** The exact sidecar text, or the exact PNG text value (null: no metadata). */
  metadata: string | null
  /** What the file itself still carries (EXIF, ICC profile…), after location removal. */
  carried: string[]
  /** What was taken out (location data). */
  locationRemoved: string[]
  bytes: number
}

export interface ExportPreview {
  count: number
  items: ExportItemPreview[]
  /** Images whose file isn't available (skipped). */
  missing: number
  /** Images not shown in full (the preview reads the first ones only). */
  more: number
}

export interface ExportOptions {
  metadata: 'none' | 'sidecar' | 'png-text'
  fields: ExportField[]
  /** Remove location data from the copies (on by default: Settings → Edits & references). */
  removeLocation: boolean
}

export interface ExportResult {
  written: number
  /** Images whose file wasn't available (missing, or a drive that isn't connected). */
  skipped: string[]
  folder: string
}

// ─── The gallery's answer as it crosses IPC (Phase 8) ─────────────────

/**
 * Every GalleryCard field, in one place: the packed answer has one array per
 * field (a missing optional field is null there), so 20,000 cards cross IPC
 * as a few arrays instead of 20,000 objects that each repeat every key. At
 * 20,000 images that took the unfiltered "All" query from ~142 ms to a
 * fraction of it (numbers in the Phase 8 PR).
 */
const CARD_KEYS = [
  'id',
  'name',
  'width',
  'height',
  'format',
  'media',
  'durationMs',
  'animated',
  'svgStill',
  'favorite',
  'rating',
  'createdAt',
  'costUsd',
  'origin',
  'model',
  'prompt',
  'file',
  'pending',
  'version'
] as const satisfies readonly (keyof GalleryCard)[]

// A field added to GalleryCard but not to CARD_KEYS fails to compile here.
type MissingKey = Exclude<keyof GalleryCard, (typeof CARD_KEYS)[number]>
const allKeys: [MissingKey] extends [never] ? true : MissingKey = true
void allKeys

export type PackedCards = { [K in keyof GalleryCard]-?: (GalleryCard[K] | null)[] }

export interface PackedGalleryResult extends Omit<GalleryResult, 'cards'> {
  count: number
  columns: PackedCards
}

export function packGalleryResult(r: GalleryResult): PackedGalleryResult {
  const { cards, ...rest } = r
  const columns = {} as Record<string, unknown[]>
  for (const k of CARD_KEYS) {
    const col = new Array<unknown>(cards.length)
    for (let i = 0; i < cards.length; i++) col[i] = cards[i][k] ?? null
    columns[k] = col
  }
  return { ...rest, count: cards.length, columns: columns as PackedCards }
}

/** Back to the cards, exactly as they were (a null field is left out, as before). */
export function unpackGalleryResult(p: PackedGalleryResult): GalleryResult {
  const { count, columns, ...rest } = p
  const cards = new Array<GalleryCard>(count)
  const cols = columns as Record<string, unknown[]>
  for (let i = 0; i < count; i++) {
    const c: Record<string, unknown> = {}
    for (const k of CARD_KEYS) {
      const v = cols[k][i]
      if (v !== null && v !== undefined) c[k] = v
    }
    cards[i] = c as unknown as GalleryCard
  }
  return { ...rest, cards }
}
