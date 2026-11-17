// The app's records, as JSON files written atomically (CLAUDE.md hard rule 5:
// no native modules). One file per collection under db/:
//   projects.json, sessions.json (the index; messages get a file per session
//   in Phase 2), assets.json (every image).
// Each file has a schemaVersion; migrate() upgrades older files as they load.

import { join } from 'node:path'
import type { Asset, Project, Session } from '@shared/entities'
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

  /** Remove and return the record (the Trash keeps it). */
  remove(id: string): T | undefined {
    const item = this.index.get(id)
    if (!item) return undefined
    this.index.delete(id)
    this.save()
    return item
  }

  private save(): void {
    this.store.set({ schemaVersion: SCHEMA_VERSION, items: [...this.index.values()] })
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

  constructor(dataDir: string, roots: readonly string[]) {
    const dir = join(dataDir, 'db')
    this.projects = new Collection<Project>(join(dir, 'projects.json'), roots)
    this.sessions = new Collection<Session>(join(dir, 'sessions.json'), roots)
    this.assets = new Collection<Asset>(join(dir, 'assets.json'), roots)
  }

  async load(): Promise<void> {
    await Promise.all([this.projects.load(), this.sessions.load(), this.assets.load()])
  }

  async flush(): Promise<void> {
    await Promise.all([this.projects.flush(), this.sessions.flush(), this.assets.flush()])
  }
}
