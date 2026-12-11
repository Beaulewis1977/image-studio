// PR #11 review round 3: secrets masked from their first character while a
// reply streams in; the app's own serve rule is never lost (a failed cleanup
// keeps it on record and nothing new is added); only an HTTPS rule is the
// app's; Confirm on PC comes from the app's own settings; push alerts can't
// be turned on, nor the PC's push keys made, in read-only mode. A fake
// Tailscale, fake providers and a push "service" in the test: nothing goes out.

import { createECDH } from 'node:crypto'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppSettings } from '../src/shared/types'
import type { Message } from '../src/shared/chat'
import { DEFAULT_PHONE, type PhoneSettings } from '../src/shared/phone'
import { JsonStore } from '../src/main/core/json-store'
import { emptyPhoneFile, parsePhoneFile, type PhoneFile } from '../src/main/phone/devices'
import { PhoneService } from '../src/main/phone/service'
import { toPhone } from '../src/main/phone/scrub'
import {
  fakeTailscale,
  parseServe,
  serveOffArgs,
  TailscaleClient
} from '../src/main/phone/tailscale'
import type { PushPost } from '../src/main/phone/webpush'
import { PcOnlyError } from '../src/main/chat/service'
import { chatHarness, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp, testKeyBox } from './helpers'
import { harnessChanged, until } from './until'

describe('secrets in a reply that streams in', () => {
  it('Bearer, key=, sk- and labelled values are masked from their first character', () => {
    const snapshots = [
      'Bearer a',
      'Bearer abcdefg',
      'use key=k',
      'key: "ab"',
      'sk-a',
      'sk-proj-ab',
      'token=t'
    ]
    for (const s of snapshots) {
      const out = toPhone(s, { hide: [] }) as string
      expect(out).not.toMatch(/Bearer [a-z]|key=k|"ab"|sk-a|sk-proj-ab|token=t/)
    }
    expect(toPhone('Bearer abcdefg and more', { hide: [] })).toBe('Bearer … and more')
  })
})

describe('only an HTTPS rule is the app’s', () => {
  it('a plain-HTTP rule to the app’s server is someone else’s', () => {
    const rule = (flags: object): string =>
      JSON.stringify({
        TCP: { '8444': flags },
        Web: { 'pc.ts.net:8444': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47822' } } } }
      })
    const opts = { httpsPort: 8444, localPort: 47822 }
    expect(parseServe(rule({ HTTPS: true }), opts)).toBe('on')
    expect(parseServe(rule({ HTTP: true }), opts)).toBe('conflict')
  })
})

// ─── The serve rule the app recorded ──────────────────────────────────

let dir: string
let settings: PhoneSettings
let calls: string[][]
let store: JsonStore<PhoneFile>
let svc: PhoneService | undefined

function service(
  existing: Record<string, string>,
  failOff?: () => boolean,
  extra: {
    funnel?: string[]
    tailscale?: TailscaleClient
    pushPost?: PushPost
    fixtures?: boolean
  } = {}
): PhoneService {
  store = new JsonStore<PhoneFile>(join(dir, 'phone.json'), [dir], emptyPhoneFile, {
    parse: parsePhoneFile
  })
  svc = new PhoneService({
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
    tailscale: extra.tailscale ?? fakeTailscale({ existing, calls, failOff, funnel: extra.funnel }),
    pushPost: extra.pushPost,
    keys: testKeyBox(),
    appVersion: '0.6.0',
    fixtures: extra.fixtures ?? true,
    scrub: () => ({ hide: [] })
  })
  return svc
}

const ruleCalls = (): string[][] => calls.filter((c) => c[0] === 'serve' && c[1] !== 'status')
// Port 0: any free local port (the real ones may be busy on this PC).
const LOCAL = 'http://127.0.0.1:0'

describe('the app’s recorded serve rule is never lost', () => {
  beforeEach(async () => {
    dir = await makeTemp('phone-review-3')
    calls = []
  })
  afterEach(async () => {
    await svc?.shutdown()
    svc = undefined
    await removeTemp(dir)
  })

  it('an earlier rule that can’t be removed stays on record, and nothing new is added; then it goes first', async () => {
    let fail = true
    settings = { ...DEFAULT_PHONE, enabled: true, port: 0, httpsPort: 8444 }
    const phone = service({ '8443': LOCAL }, () => fail)
    store.update((f) => {
      f.serveRule = { httpsPort: 8443, target: LOCAL }
    })
    let st = await phone.start()
    expect(st.error).toMatch(/earlier Tailscale rule on port 8443 couldn’t be removed.*Try again/)
    expect(st.running).toBe(false)
    expect(store.value.serveRule).toEqual({ httpsPort: 8443, target: LOCAL })
    expect(ruleCalls()).toEqual([serveOffArgs(8443)]) // no new rule
    fail = false
    st = await phone.start()
    expect(st.error).toBeUndefined()
    expect(ruleCalls().slice(1)).toEqual([
      serveOffArgs(8443),
      ['serve', '--bg', '--yes', '--https=8444', LOCAL]
    ])
    expect(store.value.serveRule).toEqual({ httpsPort: 8444, target: LOCAL })
  })

  it('a rule on port 443 (the setting reset to 8444) is removed before the new one', async () => {
    settings = { ...DEFAULT_PHONE, enabled: true, port: 0, httpsPort: 8444 }
    const phone = service({ '443': LOCAL })
    store.update((f) => {
      f.serveRule = { httpsPort: 443, target: LOCAL }
    })
    await phone.start()
    expect(ruleCalls()).toEqual([
      serveOffArgs(443),
      ['serve', '--bg', '--yes', '--https=8444', LOCAL]
    ])
  })

  it('a recorded rule someone else replaced: forgotten, left alone', async () => {
    settings = { ...DEFAULT_PHONE, enabled: true, port: 0, httpsPort: 8444 }
    const phone = service({ '8443': 'http://127.0.0.1:47821' })
    store.update((f) => {
      f.serveRule = { httpsPort: 8443, target: LOCAL }
    })
    const st = await phone.start()
    expect(st.error).toBeUndefined()
    expect(ruleCalls()).toEqual([['serve', '--bg', '--yes', '--https=8444', LOCAL]])
    expect((await phone.tailscale.status(8443, 47821)).serve).toBe('on')
  })

  it('moving off the dashboard’s ports keeps another recorded rule for removal', async () => {
    settings = { ...DEFAULT_PHONE, enabled: false, port: 47821, httpsPort: 8443 }
    const phone = service({ '8443': 'http://127.0.0.1:47822' })
    store.update((f) => {
      f.serveRule = { httpsPort: 8443, target: 'http://127.0.0.1:47822' }
    })
    expect(await phone.moveOffSharedPorts()).toBe(true)
    expect(settings).toMatchObject({ httpsPort: 8444, port: 47822 })
    expect(store.value.serveRule).toEqual({ httpsPort: 8443, target: 'http://127.0.0.1:47822' })
    await phone.shutdown() // quitting removes it
    expect(ruleCalls()).toEqual([serveOffArgs(8443)])
    expect(store.value.serveRule).toBeUndefined()
  })
})

// ─── Push alerts in read-only mode ────────────────────────────────────

describe('push alerts in read-only mode', () => {
  beforeEach(async () => {
    dir = await makeTemp('phone-review-3-push')
    calls = []
  })
  afterEach(async () => {
    await svc?.shutdown()
    svc = undefined
    await removeTemp(dir)
  })

  it('read-only turned on while the push keys load: the subscription isn’t saved', async () => {
    const ecdh = createECDH('prime256v1')
    ecdh.generateKeys()
    settings = { ...DEFAULT_PHONE, enabled: true, push: true }
    const phone = service({})
    const p = phone.registry.startPairing('https://pc')
    const r = phone.registry.pair(p.code, 'Phone')
    if (!r.ok) throw new Error('pairing failed')
    const pending = phone.subscribePush(r.device.id, {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: {
        p256dh: ecdh.getPublicKey().toString('base64url'),
        auth: Buffer.alloc(16, 9).toString('base64url')
      }
    })
    settings = { ...settings, readOnly: true }
    const res = await pending
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/read-only/i)
    expect(phone.registry.pushTargets()).toHaveLength(0)
  })
})

// ─── Confirm on PC, as the app wires it ───────────────────────────────

let h: ChatHarness | undefined

describe('Confirm on PC comes from Settings → Phone & remote', () => {
  afterEach(async () => {
    await h?.close()
    h = undefined
  })

  it('off in the settings: the phone may OK an over-limit request (no policy passed in)', async () => {
    h = await chatHarness('phone-confirm-setting', {
      phone: { ...DEFAULT_PHONE, confirmOnPc: true },
      spending: { askAboveUsd: 0.0001 }
    } as Partial<AppSettings>)
    const user = async (sid: string): Promise<Message> =>
      (await h!.messages(sid)).find((m) => m.role === 'user')!
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'), 'phone')
    await until(
      "(await user(s.id))?.status.toBe('waiting')",
      async () => expect((await user(s.id))?.status).toBe('waiting'),
      harnessChanged(h)
    )
    await expect(
      h.chat.confirm(s.id, (await user(s.id)).id, null, true, 'phone')
    ).rejects.toBeInstanceOf(PcOnlyError)
    h.settings.phone = { ...h.settings.phone, confirmOnPc: false }
    await h.chat.confirm(s.id, (await user(s.id)).id, null, true, 'phone')
    const ms = await h.idle(s.id)
    expect(ms.find((m) => m.role === 'assistant')?.status).toBe('done')
  })
})

// ─── Final check ──────────────────────────────────────────────────────

describe('final check', () => {
  beforeEach(async () => {
    dir = await makeTemp('phone-final')
    calls = []
  })
  afterEach(async () => {
    await svc?.shutdown()
    svc = undefined
    await removeTemp(dir)
  })

  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
    keys: {
      p256dh: ecdh.getPublicKey().toString('base64url'),
      auth: Buffer.alloc(16, 9).toString('base64url')
    }
  }

  it('a Funnel rule already forwarding to the local port: the server never listens', async () => {
    settings = { ...DEFAULT_PHONE, enabled: true, port: 0, httpsPort: 8444 }
    const phone = service({ '443': LOCAL }, undefined, { funnel: ['443'] })
    const st = await phone.start()
    expect(st.running).toBe(false)
    expect(st.error).toMatch(/port 443, with Funnel: the public internet.*wasn’t turned on/)
    expect(ruleCalls()).toEqual([])
  })

  it('Tailscale can’t be found: its rule isn’t taken as removed (kept on record, tried again)', async () => {
    const missing = new TailscaleClient(
      async () => ({ code: 0, stdout: '', stderr: '' }),
      async () => undefined
    )
    expect((await missing.serveOff(8444, 47822)).ok).toBe(false)
    settings = { ...DEFAULT_PHONE, enabled: true, port: 0, httpsPort: 8444 }
    const phone = service({}, undefined, { tailscale: missing })
    store.update((f) => {
      f.serveRule = { httpsPort: 8444, target: LOCAL }
    })
    const st = await phone.stop()
    expect(st.error).toMatch(/can’t be found/)
    expect(store.value.serveRule).toEqual({ httpsPort: 8444, target: LOCAL })
  })

  it('read-only turned on while new push keys are made: nothing is saved', async () => {
    settings = { ...DEFAULT_PHONE, enabled: true, push: true }
    const phone = service({})
    const p = phone.registry.startPairing('https://pc')
    const r = phone.registry.pair(p.code, 'Phone')
    if (!r.ok) throw new Error('pairing failed')
    const pending = phone.subscribePush(r.device.id, subscription)
    settings = { ...settings, readOnly: true } // while the key is being sealed
    expect((await pending).ok).toBe(false)
    expect(store.value.vapid).toBeUndefined()
    await expect(phone.pushPublicKey()).rejects.toThrow(/read-only/)
    expect(store.value.vapid).toBeUndefined()
  })

  it('read-only: a subscription the push service says is gone is kept, and dropped once it’s off', async () => {
    settings = { ...DEFAULT_PHONE, enabled: true, push: true }
    const phone = service({}, undefined, {
      fixtures: false,
      pushPost: async () => ({ status: 410 })
    })
    const p = phone.registry.startPairing('https://pc')
    const r = phone.registry.pair(p.code, 'Phone')
    if (!r.ok) throw new Error('pairing failed')
    expect((await phone.subscribePush(r.device.id, subscription)).ok).toBe(true)
    settings = { ...settings, readOnly: true }
    expect(await phone.webPush({ kind: 'test' }, r.device.id)).toBe(0)
    expect(phone.registry.pushTargets()).toHaveLength(1)
    settings = { ...settings, readOnly: false }
    await phone.webPush({ kind: 'test' }, r.device.id)
    expect(phone.registry.pushTargets()).toHaveLength(0)
  })
})
