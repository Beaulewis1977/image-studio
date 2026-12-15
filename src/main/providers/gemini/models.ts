// The Gemini models the key in use can use (GET /v1beta/models), cached in
// gemini-models-cache.json so the pickers work offline and at start. Only
// the ids are kept, and (1.9.0) which of them list generateContent: what each
// model can do comes from the capability map (new chat models: isNewChatModel).
// Shaped like the OpenAI provider's ModelsService (same rules: a request made
// for an older key never fills the cache for the new one).

import type { ErrorInfo } from '@shared/providers/types'
import { JsonStore } from '../../core/json-store'
import { log } from '../../core/logger'
import { ProviderError } from '../types'
import { modelId, type GeminiClient } from './client'

interface Cache {
  version: 1
  fetchedAt: number
  ids: string[]
  /** The ids whose supportedGenerationMethods has generateContent (absent: a cache from before 1.9.0). */
  generate?: string[]
}

export class GeminiModels {
  private readonly store: JsonStore<Cache>
  private inFlight: { generation: number; result: Promise<void> } | null = null
  private generation = 0
  private lastError: ErrorInfo | undefined
  private readonly listeners = new Set<() => void>()

  constructor(
    path: string,
    roots: readonly string[],
    private readonly client: () => GeminiClient,
    private readonly now: () => number = Date.now
  ) {
    this.store = new JsonStore<Cache>(path, roots, () => ({ version: 1, fetchedAt: 0, ids: [] }), {
      parse: (raw) => {
        const r = raw as Partial<Cache> | null
        return {
          version: 1,
          fetchedAt: typeof r?.fetchedAt === 'number' ? r.fetchedAt : 0,
          ids: Array.isArray(r?.ids)
            ? r!.ids.filter((x): x is string => typeof x === 'string')
            : [],
          ...(Array.isArray(r?.generate)
            ? { generate: r!.generate.filter((x): x is string => typeof x === 'string') }
            : {})
        }
      }
    })
  }

  async load(): Promise<void> {
    await this.store.load()
  }

  /** The model ids the key can use (null: not read yet). */
  ids(): string[] | null {
    return this.store.value.fetchedAt ? this.store.value.ids : null
  }

  /**
   * The model lists generateContent (Google's documented field). false for a
   * cache from before 1.9.0 until the list is read again.
   */
  generates(id: string): boolean {
    return !!this.store.value.generate?.includes(id)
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
            d.ids = [...new Set(list.map(modelId))]
            d.generate = [
              ...new Set(
                list
                  .filter(
                    (m) =>
                      Array.isArray(m.supportedGenerationMethods) &&
                      m.supportedGenerationMethods.includes('generateContent')
                  )
                  .map(modelId)
              )
            ]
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
          log.warn(`Gemini models list failed: ${this.lastError.title}: ${this.lastError.message}`)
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
      d.ids = []
      d.generate = []
      d.fetchedAt = 0
    })
    this.emit()
  }

  async flush(): Promise<void> {
    await this.store.idle()
  }
}
