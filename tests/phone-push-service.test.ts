// Phase 6, push alerts from the phone service: sent when a chat finishes,
// fails or starts waiting for an OK; only `{v, kind, ref}` (the chat's id),
// encrypted for the phone; nothing while push is off on the PC, nothing in
// fixtures mode (simulated), a subscription the push service says is gone
// is dropped; the VAPID private key is stored sealed. The "push service" is
// a function in the test: nothing goes out.

import { createDecipheriv, createECDH, createHmac } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PHONE, type PhoneSettings } from '../src/shared/phone'
import { JsonStore } from '../src/main/core/json-store'
import { emptyPhoneFile, parsePhoneFile, type PhoneFile } from '../src/main/phone/devices'
import { PhoneService } from '../src/main/phone/service'
import { fakeTailscale } from '../src/main/phone/tailscale'
import type { PushPost } from '../src/main/phone/webpush'
import { makeTemp, removeTemp, testKeyBox } from './helpers'
import { inFlight } from './until'

let dir: string
let settings: PhoneSettings
let posts: { url: string; body: Buffer }[]
let status: number
const ecdh = createECDH('prime256v1')
ecdh.generateKeys()
const auth = Buffer.alloc(16, 9)
const SID = '3f2b8c1e-9a4d-4e6f-8b2a-1c3d5e7f9a0b'

/** The phone's side: decrypt what the PC sent (RFC 8291). */
function decrypt(body: Buffer): unknown {
  const salt = body.subarray(0, 16)
  const idLen = body[20]
  const asPublic = body.subarray(21, 21 + idLen)
  const ct = body.subarray(21 + idLen)
  const secret = ecdh.computeSecret(asPublic)
  const h = (k: Buffer, d: Buffer): Buffer => createHmac('sha256', k).update(d).digest()
  const one = Buffer.from([1])
  const ikm = h(
    h(auth, secret),
    Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), asPublic, one])
  )
  const prk = h(salt, ikm)
  const cek = h(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), one])).subarray(
    0,
    16
  )
  const nonce = h(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), one])).subarray(
    0,
    12
  )
  const d = createDecipheriv('aes-128-gcm', cek, nonce)
  d.setAuthTag(ct.subarray(ct.length - 16))
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()])
  return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString('utf8'))
}

let stores: JsonStore<PhoneFile>[] = []
/** The alerts each service here began sending (activityChanged doesn't wait for them). */
let sending: ReturnType<typeof inFlight>[] = []

function service(fixtures = false): { svc: PhoneService; store: JsonStore<PhoneFile> } {
  const store = new JsonStore<PhoneFile>(join(dir, 'phone.json'), [dir], emptyPhoneFile, {
    parse: parsePhoneFile
  })
  stores.push(store)
  const post: PushPost = async (url, _headers, body) => {
    posts.push({ url, body })
    return { status }
  }
  const svc: PhoneService = new PhoneService({
    store,
    settings: () => settings,
    saveSettings: async (n) => {
      settings = { ...n }
    },
    call: async () => null,
    image: async () => undefined,
    upload: async () => null,
    layer: async () => null,
    copy: async () => null,
    web: { file: async () => undefined },
    webAppFile: join(dir, 'missing.html'),
    tailscale: fakeTailscale({}),
    keys: testKeyBox(),
    appVersion: '0.6.0',
    fixtures,
    scrub: () => ({ hide: [] }),
    pushPost: post
  })
  sending.push(inFlight(svc, 'webPush'))
  // A paired phone with push on.
  const p = svc.registry.startPairing('https://pc')
  const r = svc.registry.pair(p.code, 'Phone')
  if (!r.ok) throw new Error('pairing failed')
  svc.registry.setPush(r.device.id, {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    p256dh: ecdh.getPublicKey().toString('base64url'),
    auth: auth.toString('base64url')
  })
  return { svc, store }
}

beforeEach(async () => {
  dir = await makeTemp('phone-push')
  settings = { ...DEFAULT_PHONE, enabled: true, push: true }
  posts = []
  status = 201
})
afterEach(async () => {
  // Saved before the folder goes: a late save would make it again (CI's leftover-folder check).
  // Every alert begun has been sent (one may change the file), then the saves are flushed.
  await settle()
  await Promise.all(stores.map((s) => s.flush().catch(() => undefined)))
  stores = []
  sending = []
  await removeTemp(dir)
})

/** Every alert begun so far has been sent or refused: nothing more can be posted from it. */
const settle = async (): Promise<void> => {
  for (const s of sending) await s.ended('every alert begun to be sent')
}

describe('push alerts', () => {
  it('a chat that finishes, fails or waits: one alert each, only {v, kind, ref}', async () => {
    const { svc, store } = service()
    svc.activityChanged({ [SID]: 'busy' })
    await settle()
    expect(posts).toHaveLength(0) // working isn't an alert
    svc.activityChanged({ [SID]: 'finished' })
    await settle()
    svc.activityChanged({ [SID]: 'finished' }) // unchanged: not again
    await settle()
    expect(svc.activityChanged({ [SID]: 'waiting' })).toEqual([SID])
    await settle()
    svc.activityChanged({ [SID]: 'failed' })
    await settle()
    expect(posts.map((p) => p.url)).toEqual(
      Array(3).fill('https://fcm.googleapis.com/fcm/send/abc')
    )
    expect(posts.map((p) => decrypt(p.body))).toEqual([
      { v: 1, kind: 'finished', ref: SID },
      { v: 1, kind: 'waiting', ref: SID },
      { v: 1, kind: 'failed', ref: SID }
    ])
    // The VAPID private key is sealed in phone.json, never in plain text.
    await store.flush()
    expect(store.value.vapid?.privateKey).toMatchObject({ encrypted: true, v: 2 })
  })

  it('nothing while push (or phone access) is off on the PC', async () => {
    const { svc } = service()
    settings = { ...settings, push: false }
    svc.activityChanged({ [SID]: 'finished' })
    settings = { ...settings, push: true, enabled: false }
    svc.activityChanged({ [SID]: 'failed' })
    await settle()
    expect(posts).toHaveLength(0)
  })

  it('fixtures mode: simulated, nothing posted', async () => {
    const { svc } = service(true)
    expect(await svc.webPush({ kind: 'test' })).toBe(1)
    expect(posts).toHaveLength(0)
    expect(svc.activity()[0].detail).toMatch(/simulated/)
  })

  it('a subscription the push service says is gone (410) is dropped', async () => {
    const { svc } = service()
    status = 410
    expect(await svc.webPush({ kind: 'test' })).toBe(0)
    expect(svc.registry.pushTargets()).toHaveLength(0)
    expect(svc.registry.pushEndpoints().size).toBe(0)
  })
})
