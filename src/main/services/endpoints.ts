// Your custom OpenAI-compatible endpoints (Phase 10a), in endpoints.json in
// the data folder (written atomically). No keys here: each endpoint's keys
// are in secrets.json under its id, like every provider's. Removing an
// endpoint hides it and deletes its keys (the caller does that), but keeps
// its entry, so old messages, images and costs keep its name and prices.
// Settings → Reset never touches it.

import { randomBytes } from 'node:crypto'
import {
  isEndpointId,
  endpointPatchSchema,
  endpointSchema,
  MAX_ENDPOINTS,
  type Endpoint,
  type EndpointPatch
} from '@shared/endpoints'
import { JsonStore } from '../core/json-store'
import { checkEndpointBase } from '../core/net-guard'
import { log } from '../core/logger'
import type { SecretsService } from './secrets'

interface EndpointsFile {
  version: 1
  endpoints: Endpoint[]
}

/** Any saved shape: entries that don't pass the checks are dropped (and said so in the log). */
export function parseEndpoints(raw: unknown, fake = false): EndpointsFile {
  const list = (raw as { endpoints?: unknown } | null)?.endpoints
  const out: Endpoint[] = []
  for (const e of Array.isArray(list) ? list : []) {
    const r = endpointSchema.safeParse(e)
    if (!r.success) {
      log.warn('An endpoint in endpoints.json couldn’t be read; it was left out.')
      continue
    }
    try {
      // The same checks as when it was added (a hand-edited file can't add a host).
      r.data.base = checkEndpointBase(r.data.base, fake, true)
    } catch {
      log.warn(`Endpoint ${r.data.id} has an address the app doesn’t allow; it was left out.`)
      continue
    }
    if (!out.some((o) => o.id === r.data.id)) out.push(r.data)
  }
  return { version: 1, endpoints: out }
}

const today = (): string => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const priceKey = (e: Pick<Endpoint, 'models'>): string =>
  JSON.stringify(e.models.map((m) => [m.id, m.inputUsd, m.outputUsd, m.imageUsd]))

export class EndpointStore {
  private readonly store: JsonStore<EndpointsFile>
  private readonly listeners = new Set<() => void>()
  /**
   * The endpoints the network may reach: those on disk (an added one only
   * once its save succeeded), less any being removed (blocked before its
   * removal is even written).
   */
  private committed: Endpoint[] = []
  /** Saves run one at a time, each from the state the one before it left. */
  private queue: Promise<unknown> = Promise.resolve()

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn)
    this.queue = run.catch(() => undefined)
    return run
  }

  constructor(
    path: string,
    roots: readonly string[],
    /** Fixtures mode and tests: the local fake servers only. */
    private readonly fake = false
  ) {
    this.store = new JsonStore<EndpointsFile>(path, roots, () => ({ version: 1, endpoints: [] }), {
      debounceMs: 0,
      parse: (raw) => parseEndpoints(raw, fake)
    })
  }

  async load(): Promise<void> {
    await this.store.load()
    this.committed = structuredClone(this.all())
  }

  flush(): Promise<void> {
    return this.store.flush()
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** Every endpoint, removed ones too (the registry keeps them for their names). */
  all(): Endpoint[] {
    return this.store.value.endpoints
  }

  /** The endpoints you have (not removed). */
  list(): Endpoint[] {
    return this.all().filter((e) => !e.removed)
  }

  get(id: string): Endpoint | undefined {
    return this.all().find((e) => e.id === id)
  }

  /** The bases the network may reach (rule 3): the endpoints you have, as saved; nothing else. */
  bases(): string[] {
    return this.committed.filter((e) => !e.removed).map((e) => e.base)
  }

  /** It's saved and not removed (checked at the time of each request it makes). */
  live(id: string): boolean {
    return this.committed.some((e) => e.id === id && !e.removed)
  }

  private async save(fn: (d: EndpointsFile) => void): Promise<void> {
    const before = structuredClone(this.store.value)
    this.store.update(fn)
    try {
      await this.store.flush()
    } catch (err) {
      // Not saved: nothing changes (a host is never allowed that isn't on disk).
      this.store.set(before)
      throw err
    }
    // On disk now: what the network may reach follows it (never a removed one).
    const removed = new Set(this.committed.filter((e) => e.removed).map((e) => e.id))
    this.committed = structuredClone(this.all()).map((e) =>
      removed.has(e.id) ? { ...e, removed: true } : e
    )
    for (const l of this.listeners) l()
  }

  add(input: { name: unknown; base: unknown }): Promise<Endpoint> {
    return this.serial(() => this.addNow(input))
  }

  private async addNow(input: { name: unknown; base: unknown }): Promise<Endpoint> {
    const name = endpointSchema.shape.name.parse(
      typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : input.name
    )
    if (typeof input.base !== 'string') throw new Error('Enter the endpoint’s address.')
    const base = checkEndpointBase(input.base, this.fake)
    if (this.list().length >= MAX_ENDPOINTS)
      throw new Error(`At most ${MAX_ENDPOINTS} custom endpoints.`)
    if (this.list().some((e) => e.base === base))
      throw new Error('That address is already one of your endpoints.')
    let id: string
    do id = `custom-${randomBytes(4).toString('hex')}`
    while (this.get(id))
    const e: Endpoint = endpointSchema.parse({
      id,
      name,
      base,
      streamUsage: true,
      maxTokensField: 'max_tokens',
      termsUrl: null,
      models: [],
      pricesSaved: null,
      removed: false,
      createdAt: Date.now()
    })
    await this.save((d) => {
      d.endpoints.push(e)
    })
    log.info(`Added custom endpoint ${id} (${new URL(base).host})`)
    return e
  }

  update(id: string, raw: unknown): Promise<Endpoint> {
    return this.serial(() => this.updateNow(id, raw))
  }

  private async updateNow(id: string, raw: unknown): Promise<Endpoint> {
    const patch: EndpointPatch = endpointPatchSchema.parse(raw)
    const cur = this.get(id)
    if (!cur || cur.removed) throw new Error('That endpoint isn’t there any more.')
    if (patch.termsUrl) {
      const u = new URL(patch.termsUrl)
      if (u.protocol !== 'https:' || u.username || u.password)
        throw new Error('A terms link is an https:// address.')
    }
    if (patch.models) {
      const ids = new Set<string>()
      for (const m of patch.models) {
        if (ids.has(m.id)) throw new Error(`${m.id} is in the list twice.`)
        ids.add(m.id)
      }
    }
    const next = endpointSchema.parse({ ...cur, ...patch })
    if (priceKey(next) !== priceKey(cur)) next.pricesSaved = today()
    await this.save((d) => {
      d.endpoints = d.endpoints.map((e) => (e.id === id ? next : e))
    })
    return next
  }

  /** Hidden from now on (its host is blocked at once); the caller deletes its keys. */
  async remove(id: string): Promise<void> {
    if (!this.get(id) || this.get(id)!.removed) return
    // Blocked at once, before the removal is written (and for good, even if it can't be).
    this.committed = this.committed.map((e) => (e.id === id ? { ...e, removed: true } : e))
    await this.serial(() => this.removeNow(id))
  }

  private async removeNow(id: string): Promise<void> {
    const cur = this.get(id)
    if (!cur || cur.removed) return
    await this.save((d) => {
      d.endpoints = d.endpoints.map((e) => (e.id === id ? { ...e, removed: true } : e))
    })
    log.info(`Removed custom endpoint ${id}`)
  }

  /** Fixtures mode: the fake endpoint, at this run's address (its port changes each run). */
  seedFixture(e: Omit<Endpoint, 'createdAt' | 'removed' | 'pricesSaved'>): Promise<void> {
    return this.serial(() => this.seedNow(e))
  }

  private async seedNow(e: Omit<Endpoint, 'createdAt' | 'removed' | 'pricesSaved'>): Promise<void> {
    const base = checkEndpointBase(e.base, this.fake)
    const cur = this.get(e.id)
    // A removed endpoint is never reached again (fixtures too).
    if (cur?.removed || cur?.base === base) return
    const next = endpointSchema.parse({
      ...e,
      base,
      pricesSaved: today(),
      removed: false,
      createdAt: cur?.createdAt ?? Date.now()
    })
    await this.save((d) => {
      d.endpoints = [...d.endpoints.filter((x) => x.id !== e.id), next]
    })
  }
}

/**
 * Each custom endpoint's keys match it: a key saved for another base, a
 * removed endpoint's, or one for an endpoint that isn't there at all (an
 * older backup restored without it) is dropped; you enter it again.
 */
export async function bindEndpointKeys(
  store: EndpointStore,
  secrets: Pick<SecretsService, 'dropUnbound' | 'status'>
): Promise<void> {
  const ids = new Set([
    ...store.all().map((e) => e.id),
    ...Object.keys(secrets.status().providers).filter(isEndpointId)
  ])
  for (const id of ids) {
    const e = store.get(id)
    await secrets
      .dropUnbound(id, e && !e.removed ? e.base : null)
      .catch((err: unknown) => log.warn(`Checking ${id}'s keys: ${(err as Error).message}`))
  }
}
