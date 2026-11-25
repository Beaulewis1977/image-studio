// The providers' keys in secrets.json, encrypted with Electron safeStorage
// through its asynchronous API (DPAPI on Windows). Adapted from Claude Session
// Dashboard's key storage (MIT, Copyright (c) 2026 Beau Lewis).
//
// - Never in plain text: when Windows can't encrypt, no key is saved at all.
// - Never logged (each key is registered with the logger's redaction).
// - Never sent to the renderer: it only gets the masked form (KeyInfo).
// - Decrypted only in the main process, for the request that needs it.
//
// Each provider can have several named keys, one of them in use (Phase 9a).
// OpenAI also has one optional Admin key. secrets.json keeps OpenAI's key in
// use and its Admin key in the 1.0 shape (`keys`), so 1.0 still finds them.
// Every provider's keys are also in secrets-providers.json, which 1.0 never
// touches: 1.0 rewrites secrets.json without the rest, so they're read from
// there (and a key 1.0 saved in secrets.json becomes the key in use).

import { createHash, randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { KeyInfo, KeyKind, KeyStatus, ProviderKeyStatus } from '@shared/types'
import { JsonStore } from '../core/json-store'
import { forgetSecret, log, registerSecret } from '../core/logger'

export interface KeyBox {
  /** Encryption works now (checked once at startup). */
  available(): boolean
  encrypt(plain: string): Promise<Buffer>
  /** `shouldReEncrypt`: Windows/Electron asks for it to be encrypted again. */
  decrypt(data: Buffer): Promise<{ result: string; shouldReEncrypt?: boolean }>
}

/** Encrypted with the asynchronous safeStorage API. */
export const SECRET_FORMAT = 2

/** Every provider's keys, beside secrets.json (never in a backup, like it). */
export const PROVIDERS_FILE = 'secrets-providers.json'

/** The provider whose keys the 1.0 calls (`set('api', …)`, `get('admin')`) mean. */
export const LEGACY_PROVIDER = 'openai'

export interface StoredKey {
  /** base64 ciphertext. */
  enc: string
  /** SHA-256 of the key (to recognise the same key again without storing it). */
  fp: string
  masked: string
  addedAt: number
  v: number
}

export interface NamedKey extends StoredKey {
  id: string
  name: string
}

export interface ProviderKeys {
  keys: NamedKey[]
  /** The id of the key in use (null: none). */
  active: string | null
  /** OpenAI only: the Admin key (Costs API, read-only). */
  admin?: StoredKey
}

export interface SecretsFile {
  version: 1
  /** OpenAI's key in use and its Admin key, in the 1.0 shape (kept in step). */
  keys: Partial<Record<KeyKind, StoredKey>>
  providers: Record<string, ProviderKeys>
}

export class KeyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'KeyError'
  }
}

export function keyFingerprint(key: string): string {
  return createHash('sha256').update(key, 'utf8').digest('hex')
}

/** `sk-proj-…a1B2`: the key's kind prefix and its last four characters (`AIza…a1B2` for others). */
export function maskKey(key: string): string {
  const k = key.trim()
  const prefix = /^(sk-(?:proj|admin|svcacct|None)-|sk-)/.exec(k)?.[1] ?? k.slice(0, 4)
  return `${prefix}…${k.slice(-4)}`
}

/** Why a pasted value isn't a key for this provider, or null when it looks like one. */
export function keyProblem(key: string, provider: string = LEGACY_PROVIDER): string | null {
  const k = key.trim()
  if (!k) return 'Paste a key.'
  if (/\s/.test(k)) return 'A key has no spaces or line breaks.'
  if (provider === 'openai' && !k.startsWith('sk-')) return 'OpenAI keys start with “sk-”.'
  if (k.length < 20 || k.length > 512) return 'That doesn’t look like a whole key.'
  return null
}

/** A key's name as you typed it (trimmed, one line, at most 60 characters). */
export function cleanKeyName(name: string): string {
  const n = name.replace(/\s+/g, ' ').trim()
  if (!n) throw new KeyError('Give the key a name.')
  if (n.length > 60) throw new KeyError('A key name has at most 60 characters.')
  return n
}

const PROVIDER_ID = /^[a-z][a-z0-9-]{0,40}$/

function checkProvider(provider: string): string {
  if (!PROVIDER_ID.test(provider)) throw new KeyError('Unknown provider.')
  return provider
}

function storedKey(k: unknown): StoredKey | null {
  const r = k as Partial<StoredKey> | null | undefined
  if (!r || typeof r.enc !== 'string' || typeof r.masked !== 'string' || typeof r.fp !== 'string')
    return null
  return {
    enc: r.enc,
    fp: r.fp,
    masked: r.masked,
    addedAt: typeof r.addedAt === 'number' ? r.addedAt : 0,
    v: typeof r.v === 'number' ? r.v : 1
  }
}

/** Reads any saved shape (1.0's `keys` only, or with `providers`); junk is dropped. */
export function parseSecrets(raw: unknown): SecretsFile {
  const r = raw as { keys?: Record<string, unknown>; providers?: Record<string, unknown> } | null
  const providers: Record<string, ProviderKeys> = {}
  if (r?.providers && typeof r.providers === 'object')
    for (const [id, v] of Object.entries(r.providers)) {
      if (!PROVIDER_ID.test(id) || !v || typeof v !== 'object') continue
      const p = v as { keys?: unknown; active?: unknown; admin?: unknown }
      const keys: NamedKey[] = []
      for (const k of Array.isArray(p.keys) ? p.keys : []) {
        const s = storedKey(k)
        const named = k as { id?: unknown; name?: unknown }
        if (!s || typeof named.id !== 'string' || typeof named.name !== 'string') continue
        if (keys.some((x) => x.id === named.id)) continue
        keys.push({ ...s, id: named.id, name: named.name.slice(0, 60) })
      }
      const active =
        typeof p.active === 'string' && keys.some((k) => k.id === p.active) ? p.active : null
      const admin = id === LEGACY_PROVIDER ? storedKey(p.admin) : null
      providers[id] = { keys, active, ...(admin ? { admin } : {}) }
    }
  // The 1.0 file (or a file an older version wrote again): its OpenAI keys.
  const legacyApi = storedKey(r?.keys?.api)
  const legacyAdmin = storedKey(r?.keys?.admin)
  const o = (providers[LEGACY_PROVIDER] ??= { keys: [], active: null })
  if (legacyApi) {
    const same = o.keys.find((k) => k.fp === legacyApi.fp)
    if (same) o.active = same.id
    else {
      const id = 'k1'
      o.keys.unshift({
        ...legacyApi,
        id: o.keys.some((k) => k.id === id) ? randomUUID() : id,
        name: o.keys.length ? 'Key from an older version' : 'Key 1'
      })
      o.active = o.keys[0].id
    }
  }
  if (legacyAdmin && !o.admin) o.admin = legacyAdmin
  const out: SecretsFile = { version: 1, keys: {}, providers }
  mirrorLegacy(out)
  return out
}

/** Keep `keys` (the 1.0 shape) in step with OpenAI's key in use and its Admin key. */
function mirrorLegacy(d: SecretsFile): void {
  const o = d.providers[LEGACY_PROVIDER]
  const active = o?.keys.find((k) => k.id === o.active)
  d.keys = {}
  if (active)
    d.keys.api = {
      enc: active.enc,
      fp: active.fp,
      masked: active.masked,
      addedAt: active.addedAt,
      v: active.v
    }
  if (o?.admin) d.keys.admin = { ...o.admin }
}

/** A cache key for a decrypted key: `provider:id`, or `openai:admin`. */
const slotOf = (provider: string, id: string): string => `${provider}:${id}`

export class SecretsService {
  private readonly store: JsonStore<SecretsFile>
  /** Decrypted keys, by slot. */
  private readonly cache = new Map<string, string>()
  private readonly unreadable = new Set<string>()
  private readonly listeners = new Set<(provider: string) => void>()
  /** Every provider's keys (secrets-providers.json): null when there's no such file yet. */
  private readonly pstore: JsonStore<{ version: 1; providers: Record<string, ProviderKeys> | null }>

  constructor(
    path: string,
    roots: readonly string[],
    private readonly box: KeyBox
  ) {
    this.store = new JsonStore<SecretsFile>(
      path,
      roots,
      () => ({ version: 1, keys: {}, providers: {} }),
      { debounceMs: 0, parse: parseSecrets }
    )
    this.pstore = new JsonStore<{ version: 1; providers: Record<string, ProviderKeys> | null }>(
      join(dirname(path), PROVIDERS_FILE),
      roots,
      () => ({ version: 1 as const, providers: null }),
      {
        debounceMs: 0,
        parse: (raw) => ({
          version: 1 as const,
          providers: parseSecrets({ providers: (raw as { providers?: unknown } | null)?.providers })
            .providers
        })
      }
    )
  }

  async load(): Promise<void> {
    await this.store.load()
    await this.pstore.load()
    const saved = this.pstore.value.providers
    if (saved) {
      // The providers' own file wins; secrets.json's 1.0-shape key is merged in
      // (one 1.0 saved there is added and put in use).
      this.store.set(parseSecrets({ keys: this.store.value.keys, providers: saved }))
    }
  }

  /** Every provider's keys into their own file (after each change). */
  private async keepProviders(): Promise<void> {
    this.pstore.set({ version: 1, providers: this.store.value.providers })
    await this.pstore.flush()
  }

  /** The key in use for a provider changed (added, switched or removed). */
  onChange(fn: (provider: string) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  private changed(provider: string): void {
    for (const l of this.listeners) l(provider)
  }

  private providerStatus(provider: string): ProviderKeyStatus {
    const p = this.store.value.providers[provider]
    return {
      keys: (p?.keys ?? []).map((k) => ({
        id: k.id,
        name: k.name,
        masked: k.masked,
        addedAt: k.addedAt,
        ...(this.unreadable.has(slotOf(provider, k.id)) ? { unreadable: true } : {})
      })),
      active: p?.active ?? null
    }
  }

  status(): KeyStatus {
    const o = this.store.value.providers[LEGACY_PROVIDER]
    const active = o?.keys.find((k) => k.id === o.active)
    const info = (kind: KeyKind, k: StoredKey | undefined): KeyInfo | null =>
      k ? { kind, masked: k.masked, addedAt: k.addedAt } : null
    const providers: Record<string, ProviderKeyStatus> = {}
    for (const id of Object.keys(this.store.value.providers))
      providers[id] = this.providerStatus(id)
    return {
      encryptionAvailable: this.box.available(),
      api: info('api', active),
      admin: info('admin', o?.admin),
      unreadable: [
        ...(active && this.unreadable.has(slotOf(LEGACY_PROVIDER, active.id))
          ? (['api'] as const)
          : []),
        ...(this.unreadable.has(slotOf(LEGACY_PROVIDER, 'admin')) ? (['admin'] as const) : [])
      ],
      providers
    }
  }

  /** A provider has a key in use (or, for `admin`, OpenAI's Admin key). */
  has(kind: KeyKind, provider: string = LEGACY_PROVIDER): boolean {
    const p = this.store.value.providers[provider]
    if (kind === 'admin') return !!p?.admin
    return !!p?.active
  }

  private async encrypt(provider: string, key: string): Promise<StoredKey> {
    const problem = keyProblem(key, provider)
    if (problem) throw new KeyError(problem)
    if (!this.box.available())
      throw new KeyError(
        'Windows can’t encrypt the key right now, so it wasn’t saved (keys are never stored in plain text).'
      )
    const enc = (await this.box.encrypt(key)).toString('base64')
    return {
      enc,
      fp: keyFingerprint(key),
      masked: maskKey(key),
      addedAt: Date.now(),
      v: SECRET_FORMAT
    }
  }

  private async save(provider: string, fn: (p: ProviderKeys) => void): Promise<void> {
    this.store.update((d) => {
      fn((d.providers[provider] ??= { keys: [], active: null }))
      mirrorLegacy(d)
    })
    // The providers' own file first: secrets.json may be rewritten by 1.0.
    await this.keepProviders()
    await this.store.flush()
  }

  /**
   * Add a named key and use it. The same key twice is refused (it's
   * recognised by its fingerprint, never by comparing the keys themselves).
   */
  async add(provider: string, name: string, key: string): Promise<KeyStatus> {
    checkProvider(provider)
    const k = key.trim()
    const n = cleanKeyName(name)
    const stored = await this.encrypt(provider, k)
    const p = this.store.value.providers[provider]
    if (p?.keys.some((x) => x.fp === stored.fp)) throw new KeyError('That key is saved already.')
    if (p?.keys.some((x) => x.name.toLowerCase() === n.toLowerCase()))
      throw new KeyError('A key with that name is saved already.')
    if ((p?.keys.length ?? 0) >= 20) throw new KeyError('At most 20 keys per provider.')
    const id = randomUUID()
    await this.save(provider, (d) => {
      d.keys.push({ ...stored, id, name: n })
      d.active = id
    })
    this.cache.set(slotOf(provider, id), k)
    registerSecret(k)
    log.info(`Saved a ${provider} key “${n}” (${stored.masked}) and put it in use`)
    this.changed(provider)
    return this.status()
  }

  /** Put another saved key in use. */
  async use(provider: string, id: string): Promise<KeyStatus> {
    const p = this.store.value.providers[checkProvider(provider)]
    if (!p?.keys.some((k) => k.id === id)) throw new KeyError('That key isn’t saved.')
    if (p.active === id) return this.status()
    await this.save(provider, (d) => {
      d.active = id
    })
    log.info(`Now using the ${provider} key “${p.keys.find((k) => k.id === id)?.name}”`)
    this.changed(provider)
    return this.status()
  }

  async rename(provider: string, id: string, name: string): Promise<KeyStatus> {
    const n = cleanKeyName(name)
    const p = this.store.value.providers[checkProvider(provider)]
    if (!p?.keys.some((k) => k.id === id)) throw new KeyError('That key isn’t saved.')
    if (p.keys.some((k) => k.id !== id && k.name.toLowerCase() === n.toLowerCase()))
      throw new KeyError('A key with that name is saved already.')
    await this.save(provider, (d) => {
      const k = d.keys.find((x) => x.id === id)
      if (k) k.name = n
    })
    return this.status()
  }

  /**
   * Remove a saved key from this PC (it stays valid at the provider). When it
   * was in use, no key is in use until you pick one: the app never switches
   * to another key on its own.
   */
  async delete(provider: string, id: string): Promise<KeyStatus> {
    checkProvider(provider)
    const p = this.store.value.providers[provider]
    const k = p?.keys.find((x) => x.id === id)
    if (!k) return this.status()
    const slot = slotOf(provider, id)
    const old = this.cache.get(slot)
    if (old) forgetSecret(old)
    this.cache.delete(slot)
    this.unreadable.delete(slot)
    const wasActive = p!.active === id
    await this.save(provider, (d) => {
      d.keys = d.keys.filter((x) => x.id !== id)
      if (d.active === id) d.active = null
    })
    log.info(`Removed the ${provider} key “${k.name}”`)
    if (wasActive) this.changed(provider)
    return this.status()
  }

  // ─── The 1.0 calls (OpenAI) ─────────────────────────────────────────────

  /**
   * OpenAI: `api` adds a key and uses it (named Key 1, Key 2…, the first-run
   * setup); `admin` saves the Admin key, replacing the one saved.
   */
  async set(kind: KeyKind, key: string): Promise<KeyStatus> {
    if (kind === 'api') {
      const names = new Set(
        (this.store.value.providers[LEGACY_PROVIDER]?.keys ?? []).map((k) => k.name.toLowerCase())
      )
      let n = 1
      while (names.has(`key ${n}`)) n++
      return this.add(LEGACY_PROVIDER, `Key ${n}`, key)
    }
    const k = key.trim()
    const stored = await this.encrypt(LEGACY_PROVIDER, k)
    const slot = slotOf(LEGACY_PROVIDER, 'admin')
    const old = this.cache.get(slot)
    if (old) forgetSecret(old)
    await this.save(LEGACY_PROVIDER, (d) => {
      d.admin = stored
    })
    this.cache.set(slot, k)
    this.unreadable.delete(slot)
    registerSecret(k)
    log.info(`Saved the Admin key (${stored.masked})`)
    return this.status()
  }

  /** OpenAI: `api` removes the key in use; `admin` removes the Admin key. */
  async remove(kind: KeyKind): Promise<KeyStatus> {
    const o = this.store.value.providers[LEGACY_PROVIDER]
    if (kind === 'api') return o?.active ? this.delete(LEGACY_PROVIDER, o.active) : this.status()
    const slot = slotOf(LEGACY_PROVIDER, 'admin')
    const old = this.cache.get(slot)
    if (old) forgetSecret(old)
    this.cache.delete(slot)
    this.unreadable.delete(slot)
    await this.save(LEGACY_PROVIDER, (d) => {
      delete d.admin
    })
    log.info('Removed the Admin key')
    return this.status()
  }

  /**
   * The key in use for a provider (or OpenAI's Admin key), decrypted (main
   * process only). null when none is saved or it can't be read.
   */
  async get(kind: KeyKind, provider: string = LEGACY_PROVIDER): Promise<string | null> {
    const p = this.store.value.providers[provider]
    const id = kind === 'admin' ? (provider === LEGACY_PROVIDER ? 'admin' : null) : p?.active
    if (!id) return null
    const saved = id === 'admin' ? p?.admin : p?.keys.find((k) => k.id === id)
    if (!saved) return null
    const slot = slotOf(provider, id)
    const cached = this.cache.get(slot)
    if (cached) return cached
    if (!this.box.available()) return null
    let out: { result: string; shouldReEncrypt?: boolean }
    try {
      out = await this.box.decrypt(Buffer.from(saved.enc, 'base64'))
    } catch {
      this.unreadable.add(slot)
      log.warn(`A saved ${provider} key can't be decrypted on this PC`)
      return null
    }
    if (typeof out?.result !== 'string' || keyFingerprint(out.result) !== saved.fp) {
      this.unreadable.add(slot)
      return null
    }
    const key = out.result
    this.cache.set(slot, key)
    registerSecret(key)
    if (saved.v !== SECRET_FORMAT || out.shouldReEncrypt) {
      // Re-encrypt; the stored copy is replaced only once the new one exists.
      try {
        const enc = (await this.box.encrypt(key)).toString('base64')
        this.store.update((d) => {
          const dp = d.providers[provider]
          const cur = id === 'admin' ? dp?.admin : dp?.keys.find((k) => k.id === id)
          if (cur && cur.fp === saved.fp) {
            cur.enc = enc
            cur.v = SECRET_FORMAT
          }
          mirrorLegacy(d)
        })
        await this.keepProviders()
      } catch {
        // Keep the old copy; tried again next time.
      }
    }
    return key
  }

  async flush(): Promise<void> {
    await this.store.idle()
    await this.pstore.idle()
  }
}
