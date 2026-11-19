// Reasoning efforts OpenAI refused for a model (HTTP 400 on reasoning.effort).
// Some models' pages don't list their efforts (capabilities.ts marks those
// "unconfirmed"), and lists can change. When the API refuses one:
//   - the request isn't sent again by itself (nothing was charged, and you
//     decide): the reply says so;
//   - the app remembers it for that model for a week, so the Chat picker
//     doesn't offer it and uses the nearest allowed value instead;
//   - after a week it's offered again (re-checked at most weekly).
// Settings → OpenAI account shows what's remembered.

import { familyOf } from '@shared/pricing'
import { JsonStore } from '../../core/json-store'
import { RECHECK_MS } from './tool-fallback'

interface EffortFile {
  version: 1
  /** Model family → effort → when it was refused. */
  models: Record<string, Record<string, number>>
}

export interface EffortNote {
  model: string
  effort: string
  refusedAt: number
  nextCheck: number
}

export class EffortMemory {
  private readonly store: JsonStore<EffortFile>
  private readonly listeners = new Set<() => void>()

  constructor(
    path: string,
    roots: readonly string[],
    private readonly now: () => number = Date.now
  ) {
    this.store = new JsonStore<EffortFile>(path, roots, () => ({ version: 1, models: {} }))
  }

  async load(): Promise<void> {
    await this.store.load()
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** The efforts refused for this model in the last week, with when they're offered again. */
  refused(model: string): { value: string; until: number }[] {
    const rec = this.store.value.models[familyOf(model)] ?? {}
    return Object.entries(rec)
      .filter(([, at]) => this.now() - at < RECHECK_MS)
      .map(([value, at]) => ({ value, until: at + RECHECK_MS }))
  }

  record(model: string, effort: string): void {
    const f = familyOf(model)
    this.store.update((d) => {
      d.models[f] = { ...(d.models[f] ?? {}), [effort]: this.now() }
    })
    for (const l of this.listeners) l()
  }

  /** It worked (after its week was up): forgotten. */
  accepted(model: string, effort: string): void {
    const f = familyOf(model)
    if (this.store.value.models[f]?.[effort] === undefined) return
    this.store.update((d) => {
      const rest = { ...(d.models[f] ?? {}) }
      delete rest[effort]
      if (Object.keys(rest).length) d.models[f] = rest
      else delete d.models[f]
    })
    for (const l of this.listeners) l()
  }

  /** What's remembered, for Settings. */
  status(): EffortNote[] {
    return Object.entries(this.store.value.models).flatMap(([model, rec]) =>
      Object.entries(rec).map(([effort, at]) => ({
        model,
        effort,
        refusedAt: at,
        nextCheck: at + RECHECK_MS
      }))
    )
  }

  async flush(): Promise<void> {
    await this.store.idle()
  }
}

/** Does this refusal look like "the model doesn't accept that reasoning effort"? */
export function isEffortRefusal(
  info: { kind: string; status?: number; param?: string; message?: string },
  effort: string | undefined
): boolean {
  if (!effort) return false
  if (info.kind !== 'bad_request' && info.status !== 400) return false
  if (info.param === 'reasoning.effort' || info.param === 'reasoning') return true
  return /reasoning[._ ]effort/i.test(info.message ?? '')
}
