// The app's records, as JSON files written atomically (CLAUDE.md hard rule 5:
// no native modules). One file per collection under db/:
//   projects.json, sessions.json (the index; messages get a file per session
//   in Phase 2), assets.json (every image), collections.json (Phase 4),
//   presets.json (style presets, Phase 5), recipe-presets.json (saved
//   conversions, Phase 7b).
// Phase 5 added only optional fields to projects (instructions, defaults,
// references), so no file needed upgrading.
// Each file has a schemaVersion; migrate() upgrades older files as they load.

import { join } from 'node:path'
import type {
  Asset,
  Collection as ImageCollection,
  Project,
  RecipePreset,
  Session,
  StylePreset
} from '@shared/entities'
import { JsonStore } from '../core/json-store'

export const SCHEMA_VERSION = 1

interface CollectionFile<T> {
  schemaVersion: number
  items: T[]
}

type Migration = (file: CollectionFile<unknown>) => CollectionFile<unknown>

/** Upgrades by the version they upgrade from (none yet: version 1 is the first). */
const MIGRATIONS: Record<number, Migration> = {}

export function migrate<T>(raw: unknown, valid: (x: unknown) => x is T): CollectionFile<T> {
  let file: CollectionFile<unknown> =
    raw && typeof raw === 'object' && Array.isArray((raw as CollectionFile<unknown>).items)
      ? {
          schemaVersion: Number((raw as CollectionFile<unknown>).schemaVersion) || 1,
          items: (raw as CollectionFile<unknown>).items
        }
      : { schemaVersion: SCHEMA_VERSION, items: [] }
  if (file.schemaVersion > SCHEMA_VERSION)
    throw new Error(
      `This data was saved by a newer version of Image Studio (schema ${file.schemaVersion}).`
    )
  while (file.schemaVersion < SCHEMA_VERSION) {
    const step = MIGRATIONS[file.schemaVersion]
    file = step ? step(file) : { ...file, schemaVersion: file.schemaVersion + 1 }
  }
  return { schemaVersion: SCHEMA_VERSION, items: file.items.filter(valid) }
}

const hasId = (x: unknown): x is { id: string } =>
  !!x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string'

export class Collection<T extends { id: string }> {
  private readonly store: JsonStore<CollectionFile<T>>
  private index = new Map<string, T>()
  private listeners = new Set<() => void>()

  constructor(
    path: string,
    roots: readonly string[],
    valid: (x: unknown) => x is T = hasId as (x: unknown) => x is T
  ) {
    this.store = new JsonStore<CollectionFile<T>>(
      path,
      roots,
      () => ({ schemaVersion: SCHEMA_VERSION, items: [] }),
      { parse: (raw) => migrate(raw, valid) }
    )
  }

  async load(): Promise<void> {
    await this.store.load()
    this.index = new Map(this.store.value.items.map((i) => [i.id, i]))
  }

  list(): T[] {
    return [...this.index.values()]
  }

  get(id: string): T | undefined {
    return this.index.get(id)
  }

  put(item: T): void {
    this.index.set(item.id, item)
    this.save()
  }

  /** Several at once (one save). */
  putMany(items: readonly T[]): void {
    if (!items.length) return
    for (const item of items) this.index.set(item.id, item)
    this.save()
  }

  /** How many records. */
  get size(): number {
    return this.index.size
  }

  /** Remove and return the record (the Trash keeps it). */
  remove(id: string): T | undefined {
    const item = this.index.get(id)
    if (!item) return undefined
    this.index.delete(id)
    this.save()
    return item
  }

  /** Records were added, changed or removed (called after each change, before it's saved). */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private save(): void {
    this.store.set({ schemaVersion: SCHEMA_VERSION, items: [...this.index.values()] })
    for (const l of this.listeners) l()
  }

  /** Write the collection now; rejects if it couldn't be saved (the Trash relies on that). */
  async flush(): Promise<void> {
    await this.store.flush()
  }
}

export class Database {
  readonly projects: Collection<Project>
  readonly sessions: Collection<Session>
  readonly assets: Collection<Asset>
  readonly collections: Collection<ImageCollection>
  readonly presets: Collection<StylePreset>
  readonly recipePresets: Collection<RecipePreset>

  constructor(dataDir: string, roots: readonly string[]) {
    const dir = join(dataDir, 'db')
    this.projects = new Collection<Project>(join(dir, 'projects.json'), roots)
    this.sessions = new Collection<Session>(join(dir, 'sessions.json'), roots)
    this.assets = new Collection<Asset>(join(dir, 'assets.json'), roots)
    this.collections = new Collection<ImageCollection>(join(dir, 'collections.json'), roots)
    this.presets = new Collection<StylePreset>(join(dir, 'presets.json'), roots)
    this.recipePresets = new Collection<RecipePreset>(join(dir, 'recipe-presets.json'), roots)
  }

  async load(): Promise<void> {
    await Promise.all([
      this.projects.load(),
      this.sessions.load(),
      this.assets.load(),
      this.collections.load(),
      this.presets.load(),
      this.recipePresets.load()
    ])
  }

  async flush(): Promise<void> {
    await Promise.all([
      this.projects.flush(),
      this.sessions.flush(),
      this.assets.flush(),
      this.collections.flush(),
      this.presets.flush(),
      this.recipePresets.flush()
    ])
  }
}
