// Adapted from Claude Session Dashboard's tests (MIT, Copyright (c) 2026 Beau Lewis).
//
// The phone companion's core (Phase 6): pairing and tokens (only the hash
// stored, single use, 5 minutes, failure limits, 30-day expiry, revoke), the
// Host / Origin checks, `tailscale serve` (exactly the app's rule, never
// Funnel / reset / clear), the rate limiter, the web files allow-list and the
// sealed VAPID key. The real Tailscale is never run: a fake answers.

import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { JsonStore } from '../src/main/core/json-store'
import {
  DeviceRegistry,
  emptyPhoneFile,
  hashToken,
  newPairingCode,
  normalizeCode,
  PAIRING_MAX_FAILURES,
  PAIRING_MAX_TOTAL_FAILURES,
  parsePhoneFile,
  type PhoneFile
} from '../src/main/phone/devices'
import { allowedHosts, originAllowed } from '../src/main/phone/network'
import { RateLimiter } from '../src/main/phone/rate-limit'
import { openSecret, sealSecret, SecretUnavailableError } from '../src/main/phone/secrets'
import {
  assertSafeTailscaleArgs,
  fakeTailscale,
  findLink,
  parseServe,
  parseStatus,
  serveOffArgs,
  serveOnArgs
} from '../src/main/phone/tailscale'
import { webAssets } from '../src/main/phone/web-assets'
import type { KeyBox } from '../src/main/services/secrets'
import { makeTemp, removeTemp } from './helpers'

let dir: string
let now = Date.parse('2026-11-21T12:00:00Z')
const clock = (): number => now

/** Every store a test made: saved before its folder goes (a late save would make it again). */
let stores: JsonStore<PhoneFile>[] = []

function store(): JsonStore<PhoneFile> {
  const s = new JsonStore<PhoneFile>(join(dir, 'phone.json'), [dir], emptyPhoneFile, {
    parse: parsePhoneFile
  })
  stores.push(s)
  return s
}

beforeEach(async () => {
  dir = await makeTemp('phone-core')
  now = Date.parse('2026-11-21T12:00:00Z')
})
afterEach(async () => {
  await Promise.all(stores.map((s) => s.flush().catch(() => undefined)))
  stores = []
  await removeTemp(dir)
})

describe('pairing and tokens', () => {
  it('makes readable one-time codes', () => {
    const c = newPairingCode()
    expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/)
    expect(normalizeCode('k7qm-2xra')).toBe('K7QM2XRA')
    expect(normalizeCode('O0 IL')).toBe('0011')
  })

  it('pairs once with the right code and stores only the token hash', async () => {
    const st = store()
    const reg = new DeviceRegistry(st, clock)
    const p = reg.startPairing('https://pc.tail.ts.net:8443')
    expect(p.url).toBe(`https://pc.tail.ts.net:8443/#pair=${p.code}`)
    const r = reg.pair(p.code.toLowerCase(), 'Sam’s <iPhone>', 'Safari')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.token).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(r.device.name).toBe('Sam’s iPhone')
    await st.flush()
    const saved = JSON.stringify(st.value)
    expect(saved).not.toContain(r.token)
    expect(saved).toContain(hashToken(r.token))
    // Single use.
    expect(reg.pair(p.code, 'Again').ok).toBe(false)
    expect(reg.authenticate(r.token)?.id).toBe(r.device.id)
    expect(reg.authenticate('x'.repeat(43))).toBeUndefined()
    expect(reg.authenticate(undefined)).toBeUndefined()
    // Read back from disk: the same phone, still only its hash.
    const again = store()
    await again.load()
    expect(new DeviceRegistry(again, clock).authenticate(r.token)?.id).toBe(r.device.id)
  })

  it('expires codes after 5 minutes and limits wrong guesses per phone', () => {
    const reg = new DeviceRegistry(store(), clock)
    const p = reg.startPairing('http://127.0.0.1:1')
    now += 5 * 60_000 + 1
    const late = reg.pair(p.code, 'x')
    expect(!late.ok && late.status).toBe(410)

    const p2 = reg.startPairing('http://127.0.0.1:1')
    for (let i = 0; i < PAIRING_MAX_FAILURES - 1; i++) {
      const r = reg.pair('AAAA-AAAA', 'x', '', 'ts:a:100.1.1.1')
      expect(!r.ok && r.status).toBe(403)
    }
    const last = reg.pair('AAAA-AAAA', 'x', '', 'ts:a:100.1.1.1')
    expect(!last.ok && last.status).toBe(429)
    // That phone can't use the right code any more…
    expect(reg.pair(p2.code, 'x', '', 'ts:a:100.1.1.1').ok).toBe(false)
    // …but it can't lock the real phone out either.
    expect(reg.pair(p2.code, 'Phone', '', 'ts:b:100.1.1.2').ok).toBe(true)
  })

  it('withdraws the code after too many wrong guesses from everyone together', () => {
    const reg = new DeviceRegistry(store(), clock)
    const p = reg.startPairing('h')
    for (let i = 0; i < PAIRING_MAX_TOTAL_FAILURES; i++)
      reg.pair('AAAA-AAAA', 'x', '', `ts:x:100.0.0.${i}`)
    expect(reg.pairingActive()).toBe(false)
    expect(reg.pair(p.code, 'x', '', 'ts:y:100.0.1.1').ok).toBe(false)
  })

  it('revokes phones and forgets ones unused for 30 days; last seen is kept', () => {
    const reg = new DeviceRegistry(store(), clock)
    const a = reg.pair(reg.startPairing('h').code, 'A')
    const b = reg.pair(reg.startPairing('h').code, 'B')
    if (!a.ok || !b.ok) throw new Error('pairing failed')
    reg.revoke(a.device.id)
    expect(reg.authenticate(a.token)).toBeUndefined()
    now += 10 * 24 * 3600_000
    expect(reg.authenticate(b.token)).toBeDefined()
    expect(reg.list()[0].lastSeenAt).toBe(new Date(now).toISOString())
    now += 31 * 24 * 3600_000
    expect(reg.authenticate(b.token)).toBeUndefined()
    expect(reg.list()).toEqual([])
    expect(reg.activity().map((e) => e.action)).toEqual(
      expect.arrayContaining(['pair', 'revoke', 'expire'])
    )
  })

  it('drops damaged entries when the file is read', () => {
    const f = parsePhoneFile({
      version: 1,
      devices: [
        { id: 'a', name: 'ok', tokenHash: 'a'.repeat(64), createdAt: 'x', lastSeenAt: 'x' },
        { id: 'b', name: 'plain token', tokenHash: 'secret', createdAt: 'x', lastSeenAt: 'x' },
        null
      ],
      activity: 'nope'
    })
    expect(f.devices.map((d) => d.id)).toEqual(['a'])
    expect(f.activity).toEqual([])
    expect(parsePhoneFile('garbage')).toEqual(emptyPhoneFile())
  })
})

describe('host names and origins', () => {
  it('answers only its own host names (no DNS rebinding) and origins', () => {
    const hosts = allowedHosts({
      port: 47821,
      tailscaleName: 'my-pc.tail1.ts.net.',
      httpsPort: 8443
    })
    expect([...hosts].sort()).toEqual(
      ['127.0.0.1:47821', 'localhost:47821', 'my-pc.tail1.ts.net:8443'].sort()
    )
    expect(originAllowed('https://my-pc.tail1.ts.net:8443', hosts)).toBe(true)
    for (const bad of [
      'https://evil.example',
      'https://my-pc.tail1.ts.net',
      'https://my-pc.tail1.ts.net.evil.example:8443',
      'null',
      'file://x',
      undefined
    ])
      expect(originAllowed(bad, hosts), String(bad)).toBe(false)
    const on443 = allowedHosts({ port: 1, tailscaleName: 'pc.ts.net', httpsPort: 443 })
    expect(on443.has('pc.ts.net')).toBe(true)
    expect(originAllowed('https://pc.ts.net', on443)).toBe(true)
  })
})

describe('tailscale serve', () => {
  it('adds and removes exactly the app’s rule', () => {
    expect(serveOnArgs(8443, 47821)).toEqual([
      'serve',
      '--bg',
      '--yes',
      '--https=8443',
      'http://127.0.0.1:47821'
    ])
    expect(serveOffArgs(8443)).toEqual(['serve', '--yes', '--https=8443', 'off'])
  })

  it('never runs Funnel, reset, clear or up', () => {
    for (const bad of [
      ['funnel', '443', 'on'],
      ['serve', 'reset'],
      ['serve', 'clear', 'svc:x'],
      ['up'],
      ['up', '--reset'],
      ['serve', '--bg', 'http://127.0.0.1:1'],
      ['serve', '--funnel', '--https=443', 'x'],
      ['logout']
    ])
      expect(() => assertSafeTailscaleArgs(bad)).toThrow()
    for (const ok of [
      serveOnArgs(8443, 1),
      serveOffArgs(8443),
      ['status', '--json'],
      ['serve', 'status', '--json']
    ])
      expect(() => assertSafeTailscaleArgs(ok)).not.toThrow()
  })

  it('reads the serve status: the app’s, someone else’s, or Funnel', () => {
    const o = { httpsPort: 8443, localPort: 47821 }
    expect(parseServe('{}', o)).toBe('off')
    const ours = {
      TCP: { '8443': { HTTPS: true } },
      Web: { 'pc.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47821' } } } }
    }
    expect(parseServe(JSON.stringify(ours), o)).toBe('on')
    const other = {
      TCP: { '8443': { HTTPS: true } },
      Web: { 'pc.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } }
    }
    expect(parseServe(JSON.stringify(other), o)).toBe('conflict')
    expect(
      parseServe(JSON.stringify({ ...ours, AllowFunnel: { 'pc.ts.net:8443': true } }), o)
    ).toBe('conflict')
    const elsewhere = {
      TCP: { '443': { HTTPS: true } },
      Web: { 'pc.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } } }
    }
    expect(parseServe(JSON.stringify(elsewhere), o)).toBe('off')
    expect(parseServe('not json', o)).toBe('unknown')
  })

  it('reads status: signed in, MagicDNS name, HTTPS certificates and phones', () => {
    const s = parseStatus(
      JSON.stringify({
        Version: '1.104.2-t1',
        BackendState: 'Running',
        Self: { DNSName: 'my-pc.tail1.ts.net.' },
        CertDomains: ['my-pc.tail1.ts.net'],
        Peer: {
          x: { HostName: 'pixel', OS: 'android', Online: false },
          y: { HostName: 'nas', OS: 'linux' }
        }
      })
    )
    expect(s).toMatchObject({
      version: '1.104.2',
      loggedIn: true,
      dnsName: 'my-pc.tail1.ts.net',
      httpsEnabled: true
    })
    expect(s.phones).toEqual([{ name: 'pixel', os: 'Android', online: false }])
    expect(
      parseStatus(
        JSON.stringify({ BackendState: 'NeedsLogin', AuthURL: 'https://login.tailscale.com/a/abc' })
      )
    ).toMatchObject({ loggedIn: false, authUrl: 'https://login.tailscale.com/a/abc' })
    expect(
      parseStatus(JSON.stringify({ BackendState: 'NeedsLogin', AuthURL: 'https://evil.example/a' }))
        .authUrl
    ).toBeUndefined()
    expect(findLink('visit:\n\n\thttps://login.tailscale.com/f/serve?node=n1\n')).toBe(
      'https://login.tailscale.com/f/serve?node=n1'
    )
  })

  it('turning off removes only the app’s rule; a busy port is never taken over', async () => {
    const calls: string[][] = []
    const ts = fakeTailscale({ existing: { '443': 'http://127.0.0.1:3000' }, calls })
    expect(await ts.serveOn(8443, 47821)).toEqual({ ok: true, added: true })
    expect((await ts.status(8443, 47821)).serve).toBe('on')
    expect(await ts.serveOff(8443, 47821)).toEqual({ ok: true })
    expect((await ts.status(443, 3000)).serve).toBe('on') // theirs is still there
    expect(calls.filter((c) => c[0] === 'serve' && c[1] !== 'status')).toEqual([
      serveOnArgs(8443, 47821),
      serveOffArgs(8443)
    ])

    const busy = fakeTailscale({ existing: { '8443': 'http://127.0.0.1:9999' }, calls: [] })
    const r = await busy.serveOn(8443, 47821)
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/is used by another app/)
    expect((await busy.serveOff(8443, 47821)).ok).toBe(false)
    expect((await busy.status(8443, 9999)).serve).toBe('on')
  })

  it('passes on the link when Tailscale wants HTTPS turned on first', async () => {
    const ts = fakeTailscale({ httpsEnabled: false })
    expect(await ts.serveOn(8443, 1)).toEqual({
      ok: false,
      link: 'https://login.tailscale.com/f/serve?node=abc123'
    })
  })
})

describe('helpers', () => {
  it('rate-limits with sliding windows', () => {
    const rl = new RateLimiter([{ max: 2, windowMs: 1000 }], clock)
    expect(rl.take('a')).toBe(true)
    expect(rl.take('a')).toBe(true)
    expect(rl.take('a')).toBe(false)
    expect(rl.take('b')).toBe(true)
    expect(rl.retryAfter('a')).toBe(1)
    now += 1001
    expect(rl.take('a')).toBe(true)
  })

  it('serves only allow-listed web files from the build folder', async () => {
    const web = webAssets(dir, (size) => Buffer.from(`png${size}`))
    expect(await web.file('/icons/icon-192.png')).toMatchObject({ type: 'image/png' })
    expect(await web.file('/icons/apple-touch-icon.png')).toMatchObject({
      body: Buffer.from('png180')
    })
    expect(await web.file('/icons/icon-64.png')).toBeUndefined()
    for (const p of [
      '/index.html',
      '/../phone.json',
      '/assets/../../x.js',
      '/assets/%2e%2e/x.js',
      '/phone.json'
    ])
      expect(await web.file(p)).toBeUndefined()
  })

  it('the VAPID key is sealed with safeStorage, never saved in plain text', async () => {
    const box = (available: boolean): KeyBox => ({
      available: () => available,
      encrypt: async (s) => Buffer.from(`enc:${s}`),
      decrypt: async (b) => ({ result: b.toString().slice(4) })
    })
    const sealed = await sealSecret(box(true), 'private-key')
    expect(sealed).toMatchObject({ encrypted: true, v: 2 })
    expect(sealed.value).not.toContain('private-key')
    expect((await openSecret(box(true), sealed)).plain).toBe('private-key')
    await expect(sealSecret(box(false), 'x')).rejects.toBeInstanceOf(SecretUnavailableError)
    await expect(openSecret(box(false), sealed)).rejects.toBeInstanceOf(SecretUnavailableError)
    await expect(openSecret(box(true), { value: 'private-key', encrypted: false })).rejects.toThrow(
      /not encrypted/
    )
  })
})
