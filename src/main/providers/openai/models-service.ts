// The models the key can use (GET /v1/models), matched to the capability map
// and cached in models-cache.json, so the pickers work offline and at start.

import { buildCatalog, type ApiModel, type ModelCatalog } from './catalog'
import type { ConnectionResult } from '@shared/types'
import { JsonStore } from '../../core/json-store'
import { log } from '../../core/logger'
import { OpenAIError, type OpenAIClient } from './client'

export interface OpenAIModelsState {
  catalog: ModelCatalog | null
  /** The last refresh failed (the catalog shown is the cached one, if any). */
  error?: { kind: string; title: string; message: string }
  refreshing: boolean
}

interface ModelsCache {
  version: 1
  fetchedAt: number
  models: ApiModel[]
  lastConnection: ConnectionResult | null
}

export class ModelsService {
  private readonly store: JsonStore<ModelsCache>
  /** The request on its way, and the key generation it was made for. */
  private inFlight: { generation: number; result: Promise<ConnectionResult> } | null = null
  /** Bumped when the key changes: answers for an older generation are dropped. */
  private generation = 0
  private lastError: OpenAIModelsState['error']

  constructor(
    path: string,
    roots: readonly string[],
    private readonly client: () => OpenAIClient,
    private readonly now: () => Date = () => new Date()
  ) {
    this.store = new JsonStore<ModelsCache>(path, roots, () => ({
      version: 1,
      fetchedAt: 0,
      models: [],
      lastConnection: null
    }))
  }

  async load(): Promise<void> {
    await this.store.load()
  }

  catalog(): ModelCatalog | null {
    const c = this.store.value
    if (!c.fetchedAt) return null
    return buildCatalog(c.models, this.now(), c.fetchedAt)
  }

  state(): OpenAIModelsState {
    return {
      catalog: this.catalog(),
      error: this.lastError,
      refreshing: this.inFlight?.generation === this.generation
    }
  }

  lastConnection(): ConnectionResult | null {
    return this.store.value.lastConnection
  }

  /**
   * Fetch the list again. Requests for the same key share one request; a
   * request that started before the key changed (see clear) is ignored when
   * it ends, so an old key's answer never fills the cache or the new key's
   * connection test.
   */
  refresh(): Promise<OpenAIModelsState> {
    return this.run().then(() => this.state())
  }

  private run(): Promise<ConnectionResult> {
    if (this.inFlight && this.inFlight.generation === this.generation) return this.inFlight.result
    const generation = this.generation
    const current = (): boolean => generation === this.generation
    const result = (async (): Promise<ConnectionResult> => {
      const conn = await this.fetch(current)
      if (this.inFlight?.generation === generation) this.inFlight = null
      // The window hears about every finished request for the current key (a
      // background refresh at start included), so "refreshing" never sticks.
      if (current()) this.emit()
      // A request for an older key never answers as if it were the new key's.
      return current() ? conn : { ...conn, superseded: true }
    })()
    this.inFlight = { generation, result }
    this.emit()
    return result
  }

  private async fetch(current: () => boolean): Promise<ConnectionResult> {
    try {
      const models = await this.client().listModels()
      const at = this.now().getTime()
      const conn: ConnectionResult = { ok: true, at, modelCount: models.length }
      if (current()) {
        this.store.update((d) => {
          d.models = models
          d.fetchedAt = at
          d.lastConnection = conn
        })
        this.lastError = undefined
      }
      return conn
    } catch (err) {
      const info =
        err instanceof OpenAIError
          ? err.info
          : { kind: 'unknown', title: 'Couldn’t list models', message: String(err) }
      const error = { kind: info.kind, title: info.title, message: info.message }
      const conn: ConnectionResult = { ok: false, at: this.now().getTime(), error }
      if (current()) {
        this.lastError = error
        this.store.update((d) => {
          d.lastConnection = conn
        })
        log.warn(`Models list failed: ${info.title}: ${info.message}`)
      }
      return conn
    }
  }

  private listeners = new Set<() => void>()

  /** Called whenever what state() returns changes (a request starts or ends, the cache is cleared). */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(): void {
    for (const l of this.listeners) l()
  }

  /** The connection test: the models list for the key saved now, kept for the Settings page. */
  async testConnection(): Promise<ConnectionResult> {
    return this.run()
  }

  /** Forget the cached list, and any request still on its way (the key was removed or replaced). */
  clear(): void {
    this.generation++
    this.inFlight = null
    this.lastError = undefined
    this.store.update((d) => {
      d.models = []
      d.fetchedAt = 0
      d.lastConnection = null
    })
    this.emit()
  }

  async flush(): Promise<void> {
    await this.store.idle()
  }
}
