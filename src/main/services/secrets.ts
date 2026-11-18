// The OpenAI keys (API key, optional Admin key) in secrets.json, encrypted
// with Electron safeStorage through its asynchronous API (DPAPI on Windows).
// Adapted from Claude Session Dashboard's key storage (MIT, Copyright (c)
// 2026 Beau Lewis).
//
// - Never in plain text: when Windows can't encrypt, no key is saved at all.
// - Never logged (each key is registered with the logger's redaction).
// - Never sent to the renderer: it only gets the masked form (KeyInfo).
// - Decrypted only in the main process, for the request that needs it.

import { createHash } from 'node:crypto'
import type { KeyInfo, KeyKind, KeyStatus } from '@shared/types'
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

export interface StoredKey {
  /** base64 ciphertext. */
  enc: string
  /** SHA-256 of the key (to recognise the same key again without storing it). */
  fp: string
  masked: string
  addedAt: number
  v: number
}

export interface SecretsFile {
  version: 1
  keys: Partial<Record<KeyKind, StoredKey>>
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

/** `sk-proj-…a1B2`: the key's kind prefix and its last four characters. */
export function maskKey(key: string): string {
  const k = key.trim()
  const prefix = /^(sk-(?:proj|admin|svcacct|None)-|sk-)/.exec(k)?.[1] ?? k.slice(0, 3)
  return `${prefix}…${k.slice(-4)}`
}

/** Why a pasted value isn't a key, or null when it looks like one. */
export function keyProblem(key: string): string | null {
  const k = key.trim()
  if (!k) return 'Paste a key.'
  if (/\s/.test(k)) return 'A key has no spaces or line breaks.'
  if (!k.startsWith('sk-')) return 'OpenAI keys start with “sk-”.'
  if (k.length < 20 || k.length > 512) return 'That doesn’t look like a whole key.'
  return null
}

export class SecretsService {
  private readonly store: JsonStore<SecretsFile>
  private readonly cache = new Map<KeyKind, string>()
  private readonly unreadable = new Set<KeyKind>()

  constructor(
    path: string,
    roots: readonly string[],
    private readonly box: KeyBox
  ) {
    this.store = new JsonStore<SecretsFile>(path, roots, () => ({ version: 1, keys: {} }), {
      debounceMs: 0,
      parse: (raw) => {
        const keys: SecretsFile['keys'] = {}
        const r = raw as Partial<SecretsFile> | null
        for (const kind of ['api', 'admin'] as const) {
          const k = r?.keys?.[kind]
          if (
            k &&
            typeof k.enc === 'string' &&
            typeof k.masked === 'string' &&
            typeof k.fp === 'string'
          )
            keys[kind] = {
              enc: k.enc,
              fp: k.fp,
              masked: k.masked,
              addedAt: typeof k.addedAt === 'number' ? k.addedAt : 0,
              v: typeof k.v === 'number' ? k.v : 1
            }
        }
        return { version: 1, keys }
      }
    })
  }

  async load(): Promise<void> {
    await this.store.load()
  }

  status(): KeyStatus {
    const info = (kind: KeyKind): KeyInfo | null => {
      const k = this.store.value.keys[kind]
      return k ? { kind, masked: k.masked, addedAt: k.addedAt } : null
    }
    return {
      encryptionAvailable: this.box.available(),
      api: info('api'),
      admin: info('admin'),
      unreadable: [...this.unreadable]
    }
  }

  has(kind: KeyKind): boolean {
    return !!this.store.value.keys[kind]
  }

  /** Encrypt and save a key, replacing the one saved. */
  async set(kind: KeyKind, key: string): Promise<KeyStatus> {
    const k = key.trim()
    const problem = keyProblem(k)
    if (problem) throw new KeyError(problem)
    if (!this.box.available())
      throw new KeyError(
        'Windows can’t encrypt the key right now, so it wasn’t saved (keys are never stored in plain text).'
      )
    const enc = (await this.box.encrypt(k)).toString('base64')
    const old = this.cache.get(kind)
    if (old) forgetSecret(old)
    this.store.update((d) => {
      d.keys[kind] = {
        enc,
        fp: keyFingerprint(k),
        masked: maskKey(k),
        addedAt: Date.now(),
        v: SECRET_FORMAT
      }
    })
    await this.store.flush()
    this.cache.set(kind, k)
    this.unreadable.delete(kind)
    registerSecret(k)
    log.info(`Saved the ${kind === 'api' ? 'API' : 'Admin'} key (${maskKey(k)})`)
    return this.status()
  }

  async remove(kind: KeyKind): Promise<KeyStatus> {
    const old = this.cache.get(kind)
    if (old) forgetSecret(old)
    this.cache.delete(kind)
    this.unreadable.delete(kind)
    this.store.update((d) => {
      delete d.keys[kind]
    })
    await this.store.flush()
    log.info(`Removed the ${kind === 'api' ? 'API' : 'Admin'} key`)
    return this.status()
  }

  /** The key, decrypted (main process only). null when none is saved or it can't be read. */
  async get(kind: KeyKind): Promise<string | null> {
    const cached = this.cache.get(kind)
    if (cached) return cached
    const saved = this.store.value.keys[kind]
    if (!saved || !this.box.available()) return null
    let out: { result: string; shouldReEncrypt?: boolean }
    try {
      out = await this.box.decrypt(Buffer.from(saved.enc, 'base64'))
    } catch {
      this.unreadable.add(kind)
      log.warn(`The saved ${kind} key can't be decrypted on this PC`)
      return null
    }
    if (typeof out?.result !== 'string' || keyFingerprint(out.result) !== saved.fp) {
      this.unreadable.add(kind)
      return null
    }
    const key = out.result
    this.cache.set(kind, key)
    registerSecret(key)
    if (saved.v !== SECRET_FORMAT || out.shouldReEncrypt) {
      // Re-encrypt; the stored copy is replaced only once the new one exists.
      try {
        const enc = (await this.box.encrypt(key)).toString('base64')
        this.store.update((d) => {
          const cur = d.keys[kind]
          if (cur && cur.fp === saved.fp) d.keys[kind] = { ...cur, enc, v: SECRET_FORMAT }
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
