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
// OpenAI also has one optional Admin key. The file keeps OpenAI's key in use
// and its Admin key under `keys` too, in the 1.0 shape, so an older version
// still finds them.

import { createHash, randomUUID } from 'node:crypto'
import type { KeyInfo, KeyKind, KeyStatus, ProviderKeyStatus } from '@shared/types'
import { JsonStore } from '../core/json-store'
import { log, registerSecret } from '../core/logger'

export interface KeyBox {
  /** Encryption works now (checked once at startup). */
  available(): boolean
  encrypt(plain: string): Promise<Buffer>
  /** `shouldReEncrypt`: Windows/Electron asks for it to be encrypted again. */
  decrypt(data: Buffer): Promise<{ result: string; shouldReEncrypt?: boolean }>
}

/** Encrypted with the asynchronous safeStorage API. */
export const SECRET_FORMAT = 2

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
  /**
   * A custom endpoint's key (Phase 10a): the base it was saved for. It's
   * only ever sent there; if the endpoint's base differs (a restored or
   * imported endpoint), the key is dropped and you enter it again.
   */
  base?: string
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

/** The most keys one provider can have. */
export const MAX_KEYS = 20

/** Keys shorter than this show no characters at all in their mask. */
const MASK_MIN = 12

/** `••••a1B2`: at most the last four characters; a short key (under 12) shows `••••` only. */
export function maskKey(key: string): string {
  const k = key.trim()
  return k.length < MASK_MIN ? '••••' : `••••${k.slice(-4)}`
}

/**
 * A saved key's mask as shown. Masks saved before 1.4 (`sk-proj-…a1B2`,
 * `AIza…a1B2`) keep only their last four characters (those keys are 20 or
 * more characters long); a custom endpoint's older mask shows none (its key
 * may be short).
 */
export function shownMask(provider: string, masked: string): string {
  if (masked === '••••' || masked.startsWith('••••')) return masked
  if (provider.startsWith('custom-')) return '••••'
  return `••••${masked.slice(-4)}`
}

/**
 * Why a key can't be this provider's own (1.13.0): each built-in provider's
 * keys have a form the others' don't, so one pasted into the wrong field is
 * never saved, nor sent to the wrong company. OpenAI's start with "sk-"
 * (Anthropic's, Admin keys too, with "sk-ant-"); Google's with neither. A
 * custom endpoint takes any key (your own endpoint on Claude's API, say).
 */
export function foreignKey(key: string, provider: string): string | null {
  const claude = key.startsWith('sk-ant-')
  if (provider === 'openai' && claude)
    return 'That’s an Anthropic key: add it under Anthropic instead. OpenAI keys start with “sk-”, not “sk-ant-”.'
  if (provider === 'openai' && !key.startsWith('sk-')) return 'OpenAI keys start with “sk-”.'
  if (provider === 'anthropic' && !claude) return 'Claude API keys start with “sk-ant-”.'
  if (provider === 'google' && key.startsWith('sk-'))
    return `That’s ${claude ? 'an Anthropic' : 'an OpenAI'} key, not a Gemini one: add it under its own provider.`
  return null
}

/** Why a pasted value isn't a key for this provider, or null when it looks like one. */
export function keyProblem(key: string, provider: string = LEGACY_PROVIDER): string | null {
  const k = key.trim()
  if (!k) return 'Paste a key.'
  if (/\s/.test(k)) return 'A key has no spaces or line breaks.'
  const foreign = foreignKey(k, provider)
  if (foreign) return foreign
  // An Admin key can't chat and manages the whole organization: never saved here.
  if (provider === 'anthropic' && k.startsWith('sk-ant-admin'))
    return 'That’s an Admin key: use a normal Claude API key, tied to one workspace.'
  // A custom endpoint's key (Phase 10a) may be short (a local server's own).
  const min = provider.startsWith('custom-') ? 1 : 20
  if (k.length < min || k.length > 512) return 'That doesn’t look like a whole key.'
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
    v: typeof r.v === 'number' ? r.v : 1,
    ...(typeof r.base === 'string' ? { base: r.base } : {})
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
  }

  async load(): Promise<void> {
    await this.store.load()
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
        masked: shownMask(provider, k.masked),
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
      k ? { kind, masked: shownMask(LEGACY_PROVIDER, k.masked), addedAt: k.addedAt } : null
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
    await this.store.flush()
  }

  /**
   * Add a named key and use it. The same key twice is refused (it's
   * recognised by its fingerprint, never by comparing the keys themselves).
   */
  async add(provider: string, name: string, key: string, base?: string): Promise<KeyStatus> {
    checkProvider(provider)
    const k = key.trim()
    const n = cleanKeyName(name)
    const stored = { ...(await this.encrypt(provider, k)), ...(base ? { base } : {}) }
    const p = this.store.value.providers[provider]
    if (p?.keys.some((x) => x.fp === stored.fp)) throw new KeyError('That key is saved already.')
    if (p?.keys.some((x) => x.name.toLowerCase() === n.toLowerCase()))
      throw new KeyError('A key with that name is saved already.')
    if ((p?.keys.length ?? 0) >= MAX_KEYS)
      throw new KeyError(`At most ${MAX_KEYS} keys per provider.`)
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
    // A removed key stays known (taken out of any error or log line) for the
    // rest of this run: a request that used it may still answer.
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

  /**
   * A custom endpoint's keys saved for another base (or for none: `base`
   * null, a removed endpoint) are deleted: a key is only ever sent to the
   * base it was saved for. Returns how many were dropped.
   */
  async dropUnbound(provider: string, base: string | null): Promise<number> {
    const stale = (this.store.value.providers[checkProvider(provider)]?.keys ?? []).filter(
      (k) => base === null || k.base !== base
    )
    for (const k of stale) await this.delete(provider, k.id)
    if (stale.length)
      log.warn(
        `Dropped ${stale.length} ${provider} key(s) saved for another address; enter it again`
      )
    return stale.length
  }

  /** The key in use for a custom endpoint, only if it was saved for exactly this base. */
  async getFor(provider: string, base: string): Promise<string | null> {
    const p = this.store.value.providers[provider]
    const saved = p?.keys.find((k) => k.id === p.active)
    if (!saved || saved.base !== base) return null
    return this.get('api', provider)
  }

  /**
   * Every saved key, decrypted once at startup and kept out of the log and
   * of provider error text (whether or not it's used this run). Keys that
   * can't be read are skipped quietly (the usual checks say so when used).
   */
  async registerAll(): Promise<void> {
    if (!this.box.available()) return
    for (const p of Object.values(this.store.value.providers))
      for (const saved of [...p.keys, ...(p.admin ? [p.admin] : [])]) {
        try {
          const out = await this.box.decrypt(Buffer.from(saved.enc, 'base64'))
          if (typeof out?.result === 'string' && keyFingerprint(out.result) === saved.fp)
            registerSecret(out.result)
        } catch {
          // unreadable: nothing to hide
        }
      }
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
    // A removed key stays known (taken out of any error or log line) for the
    // rest of this run: a request that used it may still answer.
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
    // A removed key stays known (taken out of any error or log line) for the
    // rest of this run: a request that used it may still answer.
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
    return this.decryptSaved(provider, id)
  }

  /**
   * A saved key by its fingerprint (a batch job's own key, Phase 15: the
   * same key added again is found again), whichever key is in use; its id,
   * the start of its SHA-256 and its name only (never the key). No `fp`: the
   * key in use. null when there's none.
   */
  keyRef(provider: string, fp?: string): { id: string; fp: string; name: string } | null {
    const p = this.store.value.providers[provider]
    const k =
      fp === undefined
        ? p?.keys.find((x) => x.id === p.active)
        : p?.keys.find((x) => x.fp.slice(0, 16) === fp)
    return k ? { id: k.id, fp: k.fp.slice(0, 16), name: k.name } : null
  }

  /** The saved key with that fingerprint, decrypted (main process only). */
  async getByFp(provider: string, fp: string): Promise<string | null> {
    const ref = this.keyRef(provider, fp)
    return ref ? this.decryptSaved(provider, ref.id) : null
  }

  private async decryptSaved(provider: string, id: string): Promise<string | null> {
    const p = this.store.value.providers[provider]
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
    registerSecret(key)
    // Saved in the wrong provider's field by an older version: never used.
    if (foreignKey(key, provider)) {
      log.warn(`A saved ${provider} key is another provider's, so it isn't used: remove it`)
      return null
    }
    this.cache.set(slot, key)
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
      } catch {
        // Keep the old copy; tried again next time.
      }
    }
    return key
  }

  async flush(): Promise<void> {
    await this.store.idle()
  }
}
