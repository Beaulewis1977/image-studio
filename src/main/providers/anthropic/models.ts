// The Claude models the key in use can use (GET /v1/models, free), cached in
// anthropic-models-cache.json so the pickers work offline and at start. What
// each model can do comes from the capability map; the list says which are
// there, their names and any retirement date. Shaped like GeminiModels (same
// rules: a request made for an older key never fills the cache for a new one).

import type { ErrorInfo } from '@shared/providers/types'
import { JsonStore } from '../../core/json-store'
import { log } from '../../core/logger'
import { ProviderError } from '../types'
import type { AnthropicClient } from './client'

export interface ListedModel {
  id: string
  /** 'active' or 'deprecated' (retired models aren't listed). */
  lifecycle: string
  /** Its retirement date (YYYY-MM-DD), once one is set. */
  retires?: string
}

interface Cache {
  version: 1
  fetchedAt: number
  models: ListedModel[]
}

function listed(raw: unknown): ListedModel[] {
  const m = raw as { id?: unknown; lifecycle?: unknown; retires?: unknown } | null
  if (typeof m?.id !== 'string') return []
  return [
    {
      id: m.id,
      lifecycle: typeof m.lifecycle === 'string' ? m.lifecycle : 'active',
      ...(typeof m.retires === 'string' && /^\d{4}-\d{2}-\d{2}/.test(m.retires)
        ? { retires: m.retires.slice(0, 10) }
        : {})
    }
  ]
}

export class AnthropicModels {
  private readonly store: JsonStore<Cache>
  private inFlight: { generation: number; result: Promise<void> } | null = null
  private generation = 0
  private lastError: ErrorInfo | undefined
  private readonly listeners = new Set<() => void>()

  constructor(
    path: string,
    roots: readonly string[],
    private readonly client: () => AnthropicClient,
    private readonly now: () => number = Date.now
  ) {
    this.store = new JsonStore<Cache>(
      path,
      roots,
      () => ({ version: 1, fetchedAt: 0, models: [] }),
      {
        parse: (raw) => {
          const r = raw as Partial<Cache> | null
          return {
            version: 1,
            fetchedAt: typeof r?.fetchedAt === 'number' ? r.fetchedAt : 0,
            models: Array.isArray(r?.models) ? r.models.flatMap(listed) : []
          }
        }
      }
    )
  }

  async load(): Promise<void> {
    await this.store.load()
  }

  /** The models the key can use (null: not read yet). */
  list(): ListedModel[] | null {
    return this.store.value.fetchedAt ? this.store.value.models : null
  }

  fetchedAt(): number | undefined {
    return this.store.value.fetchedAt || undefined
  }

  error(): ErrorInfo | undefined {
    return this.lastError
  }

  refreshing(): boolean {
    return this.inFlight?.generation === this.generation
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private emit(): void {
    for (const l of this.listeners) l()
  }

  refresh(): Promise<void> {
    if (this.inFlight && this.inFlight.generation === this.generation) return this.inFlight.result
    const generation = this.generation
    const current = (): boolean => generation === this.generation
    const result = (async () => {
      try {
        const list = await this.client().listModels()
        if (current()) {
          this.store.update((d) => {
            d.models = list.flatMap((m) => listed({ ...m, retires: m.retires_at }))
            d.fetchedAt = this.now()
          })
          this.lastError = undefined
        }
      } catch (err) {
        if (current()) {
          this.lastError =
            err instanceof ProviderError
              ? err.info
              : { kind: 'unknown', title: 'Couldn’t list models', message: String(err) }
          log.warn(`Claude models list failed: ${this.lastError.title}: ${this.lastError.message}`)
        }
      } finally {
        if (this.inFlight?.generation === generation) this.inFlight = null
        if (current()) this.emit()
      }
    })()
    this.inFlight = { generation, result }
    this.emit()
    return result
  }

  /** Forget the list (the key in use changed): any request on its way is ignored. */
  clear(): void {
    this.generation++
    this.inFlight = null
    this.lastError = undefined
    this.store.update((d) => {
      d.models = []
      d.fetchedAt = 0
    })
    this.emit()
  }

  async flush(): Promise<void> {
    await this.store.idle()
  }
}
