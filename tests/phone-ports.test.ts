// The phone address's port (PR #11): Image Studio's own defaults (HTTPS 8444,
// local 47822), never Claude Session Dashboard's (8443, 47821); a port another
// app's serve rule uses is never touched (the app says whose it is and which
// port is free); development builds that used 8443 move to 8444 once, leaving
// a rule that could be the dashboard's in place; the PWA's manifest is its own.
// A fake Tailscale only.

import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_PHONE, type PhoneSettings } from '../src/shared/phone'
import { JsonStore } from '../src/main/core/json-store'
import { emptyPhoneFile, parsePhoneFile, type PhoneFile } from '../src/main/phone/devices'
import { PhoneService } from '../src/main/phone/service'
import { fakeTailscale, nextFreePort, serveOffArgs, servePorts } from '../src/main/phone/tailscale'
import { makeTemp, removeTemp, testKeyBox } from './helpers'

let dir: string
let settings: PhoneSettings
let calls: string[][]
let store: JsonStore<PhoneFile>
let svc: PhoneService | undefined
const DASHBOARD = { '8443': 'http://127.0.0.1:47821' }

function service(existing: Record<string, string>): PhoneService {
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
    tailscale: fakeTailscale({ existing, calls }),
    keys: testKeyBox(),
    appVersion: '0.6.0',
    fixtures: true,
    scrub: () => ({ hide: [] })
  })
  return svc
}

const ruleCalls = (): string[][] => calls.filter((c) => c[0] === 'serve' && c[1] !== 'status')

beforeEach(async () => {
  dir = await makeTemp('phone-ports')
  calls = []
})
afterEach(async () => {
  await svc?.shutdown()
  svc = undefined
  await removeTemp(dir)
})

describe('the phone address port', () => {
  it('defaults are Image Studio’s own, never the dashboard’s', () => {
    expect(DEFAULT_PHONE.httpsPort).toBe(8444)
    expect(DEFAULT_PHONE.port).toBe(47822)
  })

  it('reads which ports serve rules use, and finds the next free one', () => {
    const used = servePorts(
      JSON.stringify({
        TCP: { '8443': { HTTPS: true }, '8444': { HTTPS: true } },
        Web: { 'pc.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:47821' } } } }
      })
    )
    expect(used.get(8443)).toBe('http://127.0.0.1:47821')
    expect(used.has(8444)).toBe(true)
    expect(nextFreePort(used, 8443)).toBe(8445)
    expect(servePorts('not json').size).toBe(0)
  })

  it('next to the dashboard: its 8443 rule is never touched; ours is 8444, and only ours goes', async () => {
    settings = { ...DEFAULT_PHONE, port: 0, httpsPort: 8444 }
    const phone = service(DASHBOARD)
    const st = await phone.start()
    expect(st.error).toBeUndefined()
    expect(st.serveRule).toEqual({ httpsPort: 8444, target: 'http://127.0.0.1:0' })
    await phone.stop()
    expect(ruleCalls()).toEqual([
      ['serve', '--bg', '--yes', '--https=8444', 'http://127.0.0.1:0'],
      serveOffArgs(8444)
    ])
    expect((await phone.tailscale.status(8443, 47821)).serve).toBe('on')
  })

  it('a port another app uses: nothing changes; it says whose and suggests a free one', async () => {
    settings = { ...DEFAULT_PHONE, port: 0, httpsPort: 8443 }
    const phone = service(DASHBOARD)
    const st = await phone.start()
    expect(st.error).toMatch(
      /Port 8443 is used by another app \(its Tailscale rule forwards to http:\/\/127\.0\.0\.1:47821\)/
    )
    expect(st.error).toMatch(/Use port 8444 instead/)
    expect(st.serveRule).toBeUndefined()
    await phone.stop()
    expect(ruleCalls()).toEqual([])
    expect((await phone.tailscale.status(8443, 47821)).serve).toBe('on')
  })

  it('a development build on the dashboard’s ports moves to 8444 once; the 8443 rule stays for the dashboard', async () => {
    settings = { ...DEFAULT_PHONE, enabled: true, port: 47821, httpsPort: 8443 }
    const phone = service(DASHBOARD)
    store.update((f) => {
      f.serveRule = { httpsPort: 8443, target: 'http://127.0.0.1:47821' }
    })
    // The real port 47822 may be busy on this PC: listen on any free one instead.
    const move = phone.moveOffSharedPorts.bind(phone)
    expect(await move()).toBe(true)
    expect(settings).toMatchObject({ httpsPort: 8444, port: 47822 })
    expect(store.value.serveRule).toBeUndefined()
    expect(ruleCalls()).toEqual([]) // the 8443 rule (it may be the dashboard's) is left alone
    expect((await phone.status(false)).notice).toMatch(/moved to port 8444.*pair again/)
    expect(await move()).toBe(false) // once
    expect((await phone.tailscale.status(8443, 47821)).serve).toBe('on')
  })
})

describe('the PWA is Image Studio’s own', () => {
  it('its manifest: own name, id, start URL, scope and icons; the worker at the root', async () => {
    const root = resolve(import.meta.dirname, '..', 'src', 'renderer')
    const m = JSON.parse(await readFile(join(root, 'public', 'manifest.webmanifest'), 'utf8'))
    expect(m).toMatchObject({ name: 'Image Studio', id: '/', start_url: '/', scope: '/' })
    expect(m.icons.map((i: { src: string }) => i.src)).toEqual([
      '/icons/icon-192.png',
      '/icons/icon-512.png',
      '/icons/maskable-512.png'
    ])
    expect(JSON.stringify(m)).not.toMatch(/Claude|Session|Dashboard/)
    // The worker's own cache and notification title (its header credits the dashboard's code).
    const sw = await readFile(join(root, 'public', 'sw.js'), 'utf8')
    expect(sw).toContain("const CACHE = 'studio-shell-")
    expect(sw).toContain("showNotification('Image Studio'")
    expect(sw).not.toMatch(/csd-/)
    const main = await readFile(join(root, 'src', 'mobile', 'main.tsx'), 'utf8')
    expect(main).toContain("register('/sw.js')")
  })
})
