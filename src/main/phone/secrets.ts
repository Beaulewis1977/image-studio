// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
//
// The phone companion's own secret in phone.json: the Web Push (VAPID)
// private key, encrypted with Electron safeStorage (DPAPI on Windows) through
// its asynchronous API. Unlike the dashboard, it's never saved in plain text:
// when Windows can't encrypt, push alerts are simply unavailable. (Pairing
// tokens aren't here: only their SHA-256 is stored, see devices.ts.)

import { SECRET_FORMAT, type KeyBox } from '../services/secrets'
import type { SealedSecret } from './devices'

/** Encryption isn't available right now: keep what's saved, try later. */
export class SecretUnavailableError extends Error {
  constructor() {
    super('Windows can’t encrypt or unlock the app’s saved keys right now.')
    this.name = 'SecretUnavailableError'
  }
}

/** The secret can't be decrypted on this PC (e.g. a profile copied from another one). */
export class SecretUnreadableError extends Error {
  constructor(cause: unknown) {
    super(`The saved key can’t be decrypted on this PC: ${String(cause)}`)
    this.name = 'SecretUnreadableError'
  }
}

export async function sealSecret(keys: KeyBox, plain: string): Promise<SealedSecret> {
  if (!keys.available()) throw new SecretUnavailableError()
  return {
    value: (await keys.encrypt(plain)).toString('base64'),
    encrypted: true,
    v: SECRET_FORMAT
  }
}

/** Read a sealed secret; `resave` is its new form when Windows asked for it to be encrypted again. */
export async function openSecret(
  keys: KeyBox,
  saved: SealedSecret
): Promise<{ plain: string; resave?: SealedSecret }> {
  if (!saved.encrypted) throw new SecretUnreadableError('not encrypted')
  if (!keys.available()) throw new SecretUnavailableError()
  let out: { result: string; shouldReEncrypt?: boolean }
  try {
    out = await keys.decrypt(Buffer.from(saved.value, 'base64'))
  } catch (err) {
    throw new SecretUnreadableError(err)
  }
  if (typeof out?.result !== 'string') throw new SecretUnreadableError('no result')
  if (saved.v === SECRET_FORMAT && out.shouldReEncrypt !== true) return { plain: out.result }
  try {
    return { plain: out.result, resave: await sealSecret(keys, out.result) }
  } catch {
    return { plain: out.result }
  }
}
