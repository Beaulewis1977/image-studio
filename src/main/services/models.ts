// The models the key can use (GET /v1/models), matched to the capability map
// and cached in models-cache.json, so the pickers work offline and at start.

import type { ModelsState } from '@shared/api'
import { buildCatalog, type ApiModel, type ModelCatalog } from '@shared/openai/models'
import type { ConnectionResult } from '@shared/types'
import { JsonStore } from '../core/json-store'
import { log } from '../core/logger'
import { OpenAIError, type OpenAIClient } from '../openai/client'

interface ModelsCache {
  version: 1
  fetchedAt: number
  models: ApiModel[]
  lastConnection: ConnectionResult | null
}

export class ModelsService {
  private readonly store: JsonStore<ModelsCache>
  private refreshing: Promise<ModelsState> | null = null
  private lastError: ModelsState['error']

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

  state(): ModelsState {
    return { catalog: this.catalog(), error: this.lastError, refreshing: !!this.refreshing }
  }

  lastConnection(): ConnectionResult | null {
    return this.store.value.lastConnection
  }

  /** Fetch the list again (one request at a time). */
  refresh(): Promise<ModelsState> {
    if (this.refreshing) return this.refreshing
    this.refreshing = (async () => {
      try {
        const models = await this.client().listModels()
        const at = this.now().getTime()
        this.store.update((d) => {
          d.models = models
          d.fetchedAt = at
          d.lastConnection = { ok: true, at, modelCount: models.length }
        })
        this.lastError = undefined
      } catch (err) {
        const info =
          err instanceof OpenAIError
            ? err.info
            : { kind: 'unknown', title: 'Couldn’t list models', message: String(err) }
        this.lastError = { kind: info.kind, title: info.title, message: info.message }
        this.store.update((d) => {
          d.lastConnection = { ok: false, at: this.now().getTime(), error: this.lastError }
        })
        log.warn(`Models list failed: ${info.title}: ${info.message}`)
      } finally {
        this.refreshing = null
      }
      return this.state()
    })()
    return this.refreshing
  }

  /** The connection test: the models list, with the result kept for the Settings page. */
  async testConnection(): Promise<ConnectionResult> {
    await this.refresh()
    return this.store.value.lastConnection ?? { ok: false, at: this.now().getTime() }
  }

  /** Forget the cached list (the key was removed or replaced). */
  clear(): void {
    this.lastError = undefined
    this.store.update((d) => {
      d.models = []
      d.fetchedAt = 0
      d.lastConnection = null
    })
  }

  async flush(): Promise<void> {
    await this.store.idle()
  }
}
