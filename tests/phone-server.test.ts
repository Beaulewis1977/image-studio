// Phase 6, the phone server end to end: the real IPC handlers (ipcMain is a
// stand-in), the real chat service against the fake OpenAI server, a fake
// Tailscale. Over HTTP on 127.0.0.1: pairing, the token in a header only,
// Host / Origin checks, the allow-list (nothing of the PC's), read-only mode,
// "only the PC can OK this", images by id only, uploads through the Phase 3
// checks, nothing of this PC's paths or keys in any answer, the live
// WebSocket, and turning it off removes only the app's own serve rule.
// No real API, no real Tailscale, no real push service.

import { pdf } from './doc-fixtures'
import { request } from 'node:http'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { unpackGalleryResult, type PackedGalleryResult } from '../src/shared/gallery'
import WebSocket from 'ws'

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined },
  BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
  dialog: {},
  clipboard: {},
  ClipboardItem: class {},
  nativeImage: {},
  shell: {},
  app: {}
}))

import type { Message } from '../src/shared/chat'
import { DEFAULT_PHONE, type PhoneSettings } from '../src/shared/phone'
import { DEFAULT_PROVIDER_SPENDING } from '../src/shared/types'
import { JsonStore } from '../src/main/core/json-store'
import { callAsPhone } from '../src/main/ipc-guard'
import { registerIpc, type IpcDeps } from '../src/main/ipc'
import { registerGalleryIpc, type GalleryIpcDeps } from '../src/main/gallery/ipc'
import { GalleryService } from '../src/main/gallery/service'
import { emptyPhoneFile, parsePhoneFile, type PhoneFile } from '../src/main/phone/devices'
import { RPC } from '../src/main/phone/rpc'
import { PhoneService } from '../src/main/phone/service'
import { fakeTailscale, serveOffArgs } from '../src/main/phone/tailscale'
import type { WebAssets } from '../src/main/phone/web-assets'
import { chatHarness, type ChatHarness } from './chat-harness'
import { photo } from './edit-fixtures'
import { testKeyBox } from './helpers'
import { harnessChanged, pushed, until } from './until'

let h: ChatHarness
let phone: PhoneService
let settings: PhoneSettings
let calls: string[][]
let port: number
/** Ids whose whole file was asked for (image()). */
let wholeFile: string[] = []

const web: WebAssets = {
  async file(path) {
    return path === '/mobile.html'
      ? {
          body: Buffer.from('<!doctype html><title>Phone</title>'),
          type: 'text/html; charset=utf-8'
        }
      : undefined
  }
}

interface Res {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: Buffer
  json: () => unknown
}

function raw(
  method: string,
  path: string,
  o: { headers?: Record<string, string>; body?: Buffer | string } = {}
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers: { Host: `127.0.0.1:${port}`, ...o.headers }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => {
          const body = Buffer.concat(chunks)
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body,
            json: () => JSON.parse(body.toString('utf8'))
          })
        })
      }
    )
    req.on('error', reject)
    req.end(o.body)
  })
}

const json = (
  token: string | null,
  path: string,
  body: unknown,
  extra: Record<string, string> = {}
) =>
  raw('POST', path, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extra
    },
    body: JSON.stringify(body)
  })

const rpc = (token: string, method: string, ...args: unknown[]) =>
  json(token, '/api/rpc', { method, args })

async function pair(name = 'Test phone'): Promise<string> {
  const p = phone.startPairing()
  if ('error' in p) throw new Error(p.error)
  const r = await json(null, '/api/pair', { code: p.code, name })
  expect(r.status).toBe(200)
  return (r.json() as { token: string }).token
}

async function start(spending?: Parameters<typeof chatHarness>[1]): Promise<void> {
  h = await chatHarness('phone-server', spending)
  const store = new JsonStore<PhoneFile>(
    join(h.dataDir, 'phone.json'),
    [h.dataDir],
    emptyPhoneFile,
    {
      parse: parsePhoneFile
    }
  )
  settings = { ...DEFAULT_PHONE, port: 0 }
  calls = []
  const gallery = new GalleryService({ db: h.db })
  registerIpc({
    info: () => ({ version: '0.6.0', dataDir: h.dataDir }),
    fixtures: true,
    dataDir: h.dataDir,
    logsDir: join(h.dataDir, 'logs'),
    libraryDir: () => h.library,
    settings: { value: h.settings, update: () => h.settings },
    secrets: { status: () => ({}) },
    account: {},
    registry: h.registry,
    chat: h.chat,
    db: h.db,
    uploads: h.uploads,
    trash: {},
    spend: h.spend,
    costs: {},
    window: () => undefined,
    applyTheme: () => undefined
  } as unknown as IpcDeps)
  registerGalleryIpc({
    gallery,
    thumbs: {},
    files: { rename: () => ({}) },
    trash: {},
    libraryDir: () => h.library,
    exportDeps: {},
    pickImage: async () => null,
    pickExportFolder: async () => null
  } as unknown as GalleryIpcDeps)
  phone = new PhoneService({
    store,
    settings: () => settings,
    saveSettings: async (next) => {
      settings = { ...next }
    },
    call: callAsPhone,
    image: async (id, kind) => {
      // An SVG the PC can't draw (too complex): why, with a path in it.
      if (kind === 'pixels' && id === 'heavy-svg') throw new Error('C:\\Users\\x\\heavy.svg')
      if (kind !== 'full' && kind !== 'download' && kind !== 'pixels') return undefined
      wholeFile.push(id)
      const f = await h.images.fileOf(id)
      if (!f) return undefined
      const { readFile } = await import('node:fs/promises')
      return { body: await readFile(f.path), type: f.mime, name: h.db.assets.get(id)?.name }
    },
    // As the app wires it (src/main/index.ts): a video's own file and size.
    video: async (id) => {
      const f = await h.images.fileOf(id)
      if (!f || !f.mime.startsWith('video/')) return undefined
      const { stat } = await import('node:fs/promises')
      return { path: f.path, size: (await stat(f.path)).size, type: f.mime }
    },
    upload: (bytes, name, imagesOnly) =>
      callAsPhone('attach:bytes', [bytes, name, imagesOnly ? 'images' : undefined]),
    layer: (kind, id, bytes) => callAsPhone('attach:layer', [kind, id, bytes]),
    copy: (id, bytes, changes) => callAsPhone('attach:copy', [id, bytes, changes]),
    web,
    webAppFile: join(h.dir, 'missing.html'),
    tailscale: fakeTailscale({ existing: { '443': 'http://127.0.0.1:3000' }, calls }),
    keys: testKeyBox(),
    appVersion: '0.6.0',
    fixtures: true,
    scrub: () => ({ hide: [h.dataDir, h.library, h.dir] })
  })
  // As the app wires it (src/main/index.ts).
  h.chat.onChange((c) => phone.chatChanged(c))
  h.chat.onPartial((p) => phone.partial(p))
  const st = await phone.start()
  expect(st.running).toBe(true)
  port = phone.server.address()!.port
}

afterEach(async () => {
  await phone?.shutdown()
  await h?.close()
})

describe('the server', () => {
  beforeEach(() => start())

  it('listens on 127.0.0.1 only, serves the app with a strict CSP, refuses other hosts', async () => {
    expect(phone.server.address()!.host).toBe('127.0.0.1')
    const page = await raw('GET', '/')
    expect(page.status).toBe(200)
    expect(String(page.headers['content-security-policy'])).toMatch(/default-src 'self'/)
    expect(String(page.headers['content-security-policy'])).toMatch(/img-src 'self' data: blob:/)
    expect(page.headers['x-frame-options']).toBe('DENY')
    const rebind = await raw('GET', '/', { headers: { Host: 'evil.example' } })
    expect(rebind.status).toBe(421)
    expect((await raw('GET', '/assets/../phone.json')).status).toBe(404)
    // The Tailscale name is answered too (that's how the phone reaches it).
    const ts = await raw('GET', '/', { headers: { Host: 'my-pc.tail1234.ts.net:8444' } })
    expect(ts.status).toBe(200)
  })

  it('needs a paired token in the Authorization header; never in the address', async () => {
    expect((await json(null, '/api/rpc', { method: 'listSessions' })).status).toBe(401)
    const token = await pair()
    expect((await rpc(token, 'listSessions')).status).toBe(200)
    expect(
      (await raw('GET', '/api/me', { headers: { Authorization: `Bearer ${token}` } })).status
    ).toBe(200)
    const inUrl = await raw('GET', `/api/me?token=${token}`)
    expect(inUrl.status).toBe(400)
    expect(JSON.stringify(phone.activity())).not.toContain(token)
    // Another site's page can't call it (CSRF), and GET isn't an API verb.
    expect(
      (
        await json(
          token,
          '/api/rpc',
          { method: 'listSessions' },
          { Origin: 'https://evil.example' }
        )
      ).status
    ).toBe(403)
    expect(
      (await raw('GET', '/api/rpc', { headers: { Authorization: `Bearer ${token}` } })).status
    ).toBe(405)
    // Revoked: refused at once.
    phone.revoke(phone.registry.list()[0].id)
    expect((await rpc(token, 'listSessions')).status).toBe(401)
  })

  it('pairing: a one-time code, rate-limited', async () => {
    const p = phone.startPairing()
    if ('error' in p) throw new Error(p.error)
    expect(p.url).toMatch(/^https:\/\/my-pc\.tail1234\.ts\.net:8444\/#pair=/)
    const wrong = await json(null, '/api/pair', { code: 'AAAA-AAAA' })
    expect(wrong.status).toBe(403)
    expect((await json(null, '/api/pair', { code: p.code })).status).toBe(200)
    // Used once: gone.
    expect((await json(null, '/api/pair', { code: p.code })).status).toBe(410)
    let last = 0
    for (let i = 0; i < 25; i++) last = (await json(null, '/api/pair', { code: 'X' })).status
    expect(last).toBe(429)
  })

  it('only the allow-list: nothing of the PC’s (keys, settings, Trash, files, links)', async () => {
    const token = await pair()
    for (const m of [
      'keyStatus',
      'setKey',
      'removeKey',
      'addKey',
      'useKey',
      'renameKey',
      'deleteKey',
      'updateSettings',
      'getInfo',
      'testConnection',
      'billingSummary',
      'costsStatus',
      'refreshCosts',
      'matchBalance',
      'trashSession',
      'trashProject',
      'trashImages',
      'trashPreset',
      'listTrash',
      'restoreFromTrash',
      'prepareDelete',
      'deleteForever',
      'exportImages',
      'exportPreview',
      'scanLibrary',
      'importFiles',
      'locatePick',
      'locate',
      'chooseLibraryFolder',
      'openFolder',
      'storageUsage',
      'openExternal',
      'copyText',
      'copyImage',
      'showImageInFolder',
      'saveImageCopy',
      'attachFiles',
      'imageBytes',
      'clearThumbnails',
      'createProject',
      'updateProject',
      'savePreset',
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty'
    ]) {
      const r = await rpc(token, m)
      expect(r.status, m).toBe(404)
    }
    // The list itself: a new entry has to be added here on purpose.
    expect(Object.keys(RPC).sort()).toMatchInlineSnapshot(`
      [
        "archiveSession",
        "branchSession",
        "confirm",
        "confirmRetry",
        "createSession",
        "editQueued",
        "estimate",
        "estimateImageAction",
        "getAsset",
        "getSettings",
        "imageDetail",
        "lineage",
        "listCollections",
        "listPresets",
        "listProjects",
        "listSessions",
        "listTags",
        "markSeen",
        "models",
        "moveSession",
        "noLocationCopy",
        "openChat",
        "pickedModel",
        "pinSession",
        "queryGallery",
        "removeQueued",
        "renameEffect",
        "renameImage",
        "renameSession",
        "resumeQueue",
        "retry",
        "runImageAction",
        "searchImages",
        "searchSessions",
        "send",
        "sendDefaults",
        "sentText",
        "sessionActivity",
        "setFavorite",
        "setSessionOptions",
        "stop",
        "stopAndSendNow",
        "stopClip",
        "updateImages",
      ]
    `)
  })

  it('a message from the phone is the phone’s; the answers hold no path, key or folder of this PC', async () => {
    const token = await pair()
    const s = (await rpc(token, 'createSession', null)).json() as { id: string }
    const r = await rpc(token, 'send', s.id, h.draft('Draw a red fox'))
    expect(r.status).toBe(200)
    const ms = await h.idle(s.id)
    const user = ms.find((m) => m.role === 'user') as Message
    expect(user.origin).toBe('phone')
    const image = ms.flatMap((m) => m.items ?? []).find((i) => i.type === 'image')
    expect(image).toBeDefined()
    const answers: string[] = []
    for (const [m, ...args] of [
      ['getSettings'],
      ['listSessions'],
      ['openChat', s.id],
      ['queryGallery', {}],
      ['models'],
      ['listProjects'],
      ['sendDefaults', s.id]
    ] as [string, ...unknown[]][]) {
      const a = await rpc(token, m, ...args)
      expect(a.status, m).toBe(200)
      answers.push(a.body.toString('utf8'))
    }
    // The answer crosses in columns (Phase 8); the phone app unpacks it.
    const hits = unpackGalleryResult(
      (await rpc(token, 'queryGallery', {})).json() as PackedGalleryResult
    )
    const first = hits.cards[0]?.id
    expect(first).toBeTruthy()
    answers.push((await rpc(token, 'getAsset', first)).body.toString('utf8'))
    answers.push((await rpc(token, 'imageDetail', first)).body.toString('utf8'))
    const all = answers.join('\n')
    for (const bad of [
      h.dir,
      h.dataDir,
      h.library,
      JSON.stringify(h.dir).slice(1, -1),
      h.key.value
    ])
      expect(all).not.toContain(bad)
    expect(all).not.toMatch(/[A-Za-z]:\\\\/)
    expect(all).not.toMatch(/"path":"[A-Za-z]:/)
    // Settings: only what the phone's screens need (no library folder, budgets, data).
    const st = (await rpc(token, 'getSettings')).json() as Record<string, unknown>
    expect(Object.keys(st).sort()).toEqual(
      ['chat', 'edits', 'gallery', 'generation', 'pickers', 'spending', 'theme'].sort()
    )
    expect(Object.keys(st.spending as object)).toEqual(['dailyCap'])
  })

  it('images: only by id, only with a token; the download is the file', async () => {
    const token = await pair()
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'))
    await h.idle(s.id)
    const id = h.db.assets.list()[0].id
    const auth = { Authorization: `Bearer ${token}` }
    expect((await raw('GET', `/api/image/${id}/full`)).status).toBe(401)
    const full = await raw('GET', `/api/image/${id}/full`, { headers: auth })
    expect(full.status).toBe(200)
    expect(String(full.headers['content-type'])).toMatch(/^image\//)
    // Opened on its own (an SVG in a new tab), nothing in it runs.
    expect(String(full.headers['content-security-policy'])).toMatch(/default-src 'none'.*sandbox/)
    // To decode on the phone (1.14.0): never kept there; one that can't be made says why.
    expect((await raw('GET', `/api/image/${id}/pixels`)).status).toBe(401)
    const px = await raw('GET', `/api/image/${id}/pixels`, { headers: auth })
    expect([px.status, px.headers['cache-control']]).toEqual([200, 'no-store'])
    const none = await raw('GET', '/api/image/heavy-svg/pixels', { headers: auth })
    expect(none.status).toBe(422)
    expect(none.body.toString()).toMatch(/can’t be drawn/)
    expect(none.body.toString()).not.toMatch(/Users/)
    const dl = await raw('GET', `/api/image/${id}/download`, { headers: auth })
    expect(String(dl.headers['content-disposition'])).toMatch(/^attachment; filename="[^"\\/]+"$/)
    expect(dl.body.equals(full.body)).toBe(true)
    for (const bad of ['..%2F..%2Fsettings.json', 'C:', 'x/full/y', `${id}/raw`])
      expect((await raw('GET', `/api/image/${bad}/full`, { headers: auth })).status).not.toBe(200)
    expect((await raw('GET', `/api/image/nope-123/full`, { headers: auth })).status).toBe(404)
  })

  it('a video: only the bytes asked for, from its file (never the whole file read; review 4)', async () => {
    const token = await pair()
    const auth = { Authorization: `Bearer ${token}` }
    // A 3 MB MP4 (its bytes only need to look like one here).
    const bytes = new Uint8Array(3 * 1024 * 1024)
    bytes.set([0, 0, 0, 0x18, ...Buffer.from('ftypisom', 'latin1')])
    for (let i = 12; i < bytes.length; i++) bytes[i] = i % 251
    const v = await h.images.save({
      bytes,
      mime: 'video/mp4',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'a clip',
      durationMs: 1000
    })
    wholeFile = []
    const probe = await raw('GET', `/api/image/${v.id}/full`, {
      headers: { ...auth, Range: 'bytes=1048576-1048577' }
    })
    expect(probe.status).toBe(206)
    expect(String(probe.headers['content-range'])).toBe(`bytes 1048576-1048577/${bytes.length}`)
    expect([...probe.body]).toEqual([1048576 % 251, 1048577 % 251])
    const tail = await raw('GET', `/api/image/${v.id}/full`, {
      headers: { ...auth, Range: 'bytes=-4' }
    })
    expect(tail.body.length).toBe(4)
    expect(
      (
        await raw('GET', `/api/image/${v.id}/full`, {
          headers: { ...auth, Range: 'bytes=9999999-' }
        })
      ).status
    ).toBe(416)
    // No Range: all of it, still streamed.
    const all = await raw('GET', `/api/image/${v.id}/full`, { headers: auth })
    expect(all.status).toBe(200)
    expect(all.body.equals(Buffer.from(bytes))).toBe(true)
    expect(String(all.headers['content-security-policy'])).toMatch(/default-src 'none'.*sandbox/)
    expect(wholeFile).toEqual([])
  })

  it('uploads go through the Phase 3 checks (type from the bytes, HEIC refused, location found)', async () => {
    const token = await pair()
    const up = (bytes: Buffer, name: string, extra: Record<string, string> = {}) =>
      raw('POST', `/api/upload?name=${encodeURIComponent(name)}`, {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png', ...extra },
        body: bytes
      })
    const ok = await up(photo(8, 8, { gps: true }), 'IMG_1.png')
    expect(ok.status).toBe(200)
    const a = ok.json() as { ok: boolean; facts: { location?: unknown }; asset: object }
    expect(a.ok).toBe(true)
    expect(a.facts.location).toBeTruthy()
    expect(a.asset).not.toHaveProperty('path')
    const heic = Buffer.concat([
      Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1')
    ])
    const refused = (await up(heic, 'IMG_2.HEIC')).json() as { ok: boolean; error: string }
    expect(refused).toMatchObject({ ok: false })
    expect(refused.error).toMatch(/JPEG or PNG/i)
    expect(
      (await up(Buffer.alloc(1), 'x', { 'Content-Length': String(65 * 1024 * 1024) })).status
    ).toBe(413)
  })

  it('the phone’s “Attach images” takes images only: a PDF named .png is refused (Phase 11)', async () => {
    const token = await pair()
    const up = (query: string) =>
      raw('POST', `/api/upload?name=report.png${query}`, {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' },
        body: Buffer.from(pdf(1))
      })
    const refused = (await up('&kind=images')).json() as { ok: boolean; error: string }
    expect(refused).toMatchObject({ ok: false, error: 'Use Attach a file for documents.' })
    expect(h.db.assets.list().some((a) => a.media === 'document')).toBe(false)
    // The phone's Attach a file (no kind) still takes it.
    const ok = (await up('')).json() as { ok: boolean; doc?: { kind: string } }
    expect(ok).toMatchObject({ ok: true, doc: { kind: 'pdf' } })
  })

  it('a file to discuss is held to its own limit by its name, before its body is read (Phase 11)', async () => {
    const token = await pair()
    const up = (name: string, length: number) =>
      raw('POST', `/api/upload?name=${encodeURIComponent(name)}`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(length),
          // Refused before its body is read: the server closes that connection.
          Connection: 'close'
        },
        body: Buffer.alloc(1)
      })
    // A text file: 1 MB; a PDF: 10 MB (the image limit is 64 MB).
    expect((await up('notes.txt', 2 * 1024 * 1024)).status).toBe(413)
    expect((await up('report.pdf', 11 * 1024 * 1024)).status).toBe(413)
    expect(h.db.assets.list().some((a) => a.media === 'document')).toBe(false)
  })
})

describe('read-only mode and what only the PC can OK', () => {
  it('read-only: looking and downloading only; no send, change or upload', async () => {
    await start()
    const token = await pair()
    await phone.update({ readOnly: true })
    expect((await rpc(token, 'listSessions')).status).toBe(200)
    const created = await rpc(token, 'createSession', null)
    expect(created.status).toBe(403)
    expect((created.json() as { error: string }).error).toMatch(/Read-only/)
    const s = h.chat.createSession()
    expect((await rpc(token, 'send', s.id, h.draft('x'))).status).toBe(403)
    expect((await rpc(token, 'confirm', s.id, 'm', null, false)).status).toBe(403)
    const up = await raw('POST', '/api/upload?name=a.png', {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png' },
      body: photo(4, 4)
    })
    expect(up.status).toBe(403)
    expect(h.fake.responses.bodies).toHaveLength(0)
  })

  it('a budget’s hard stop from the phone: “confirm this on your PC” (409 pc-only), the PC can', async () => {
    await start({
      spending: {
        providers: {
          openai: {
            ...DEFAULT_PROVIDER_SPENDING,
            budget: { enabled: true, usd: 0.0001, hardStop: true }
          }
        }
      }
    })
    const token = await pair()
    const s = h.chat.createSession()
    await rpc(token, 'send', s.id, h.draft('Draw a red fox'))
    await until(
      "(await h.messages(s.id))[0]?.status.toBe('waiting')",
      async () => expect((await h.messages(s.id))[0]?.status).toBe('waiting'),
      harnessChanged(h)
    )
    const m = (await h.messages(s.id))[0]
    const view = (await rpc(token, 'openChat', s.id)).json() as { messages: Message[] }
    expect(view.messages[0].confirm).toMatchObject({ reason: 'budget', pcOnly: true })
    const r = await rpc(token, 'confirm', s.id, m.id, null, true)
    expect(r.status).toBe(409)
    expect(r.json()).toMatchObject({ code: 'pc-only' })
    expect(h.fake.responses.bodies).toHaveLength(0)
    await h.ok(s.id, m.id) // the PC's "Send anyway"
    const ms = await h.idle(s.id)
    expect(ms.find((x) => x.role === 'assistant')?.status).toBe('done')
  })
})

describe('live updates over the WebSocket', () => {
  beforeEach(() => start())

  const connect = (origin = `http://127.0.0.1:${port}`): WebSocket =>
    new WebSocket(`ws://127.0.0.1:${port}/api/ws`, { headers: { Origin: origin } })

  const ticket = async (token: string): Promise<string> =>
    ((await json(token, '/api/ws-ticket', {})).json() as { ticket: string }).ticket

  it('signs in with a one-time ticket, then gets the open chat’s changes (scrubbed); revoking closes it', async () => {
    const token = await pair()
    const ws = connect()
    const events: { type: string; change?: { messages?: Message[] } }[] = []
    ws.on('message', (d) => events.push(JSON.parse(String(d))))
    await new Promise((r) => ws.once('open', r))
    ws.send(JSON.stringify({ type: 'auth', ticket: await ticket(token) }))
    await until(
      "expect(events.some((e) => e.type === 'ready')).toBe(true)",
      () => expect(events.some((e) => e.type === 'ready')).toBe(true),
      pushed(events)
    )
    const s = h.chat.createSession()
    ws.send(JSON.stringify({ type: 'watch', sessionId: s.id }))
    // The watch is in place once the PC says so.
    await until(
      'the watch to be acknowledged',
      () => expect(events).toContainEqual({ type: 'watching', sessionId: s.id }),
      pushed(events)
    )
    // Sent on the PC: the phone sees it as it happens.
    await h.chat.send(s.id, h.draft('Draw a red fox'))
    await h.idle(s.id)
    await until(
      "expect(events.some((e) => e.type === 'chat')).toBe(true)",
      () => expect(events.some((e) => e.type === 'chat')).toBe(true),
      pushed(events)
    )
    const text = JSON.stringify(events)
    expect(text).not.toContain(h.dir)
    expect(text).not.toContain(JSON.stringify(h.dir).slice(1, -1))
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)))
    phone.revoke(phone.registry.list()[0].id)
    expect(await closed).toBe(4403)
  })

  it('refuses other origins and bad tokens', async () => {
    const bad = connect('https://evil.example')
    const err = await new Promise<string>((r) => {
      bad.once('error', (e) => r(String(e)))
      bad.once('open', () => r('opened'))
    })
    expect(err).not.toBe('opened')
    const ws = connect()
    await new Promise((r) => ws.once('open', r))
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)))
    ws.send(JSON.stringify({ type: 'auth', token: 'x'.repeat(43) }))
    expect(await closed).toBe(4401)
  })

  it('the long-lived token is never accepted over the WebSocket; a ticket works once, and only with the header', async () => {
    const token = await pair()
    const signIn = async (msg: object): Promise<number | 'ready'> => {
      const ws = connect()
      await new Promise((r) => ws.once('open', r))
      const out = new Promise<number | 'ready'>((r) => {
        ws.once('message', (d) => {
          if (JSON.parse(String(d)).type === 'ready') {
            r('ready')
            ws.close()
          }
        })
        ws.once('close', (code) => r(code))
      })
      ws.send(JSON.stringify(msg))
      return out
    }
    expect(await signIn({ type: 'auth', token })).toBe(4401)
    const t = await ticket(token)
    expect(await signIn({ type: 'auth', ticket: t })).toBe('ready')
    expect(await signIn({ type: 'auth', ticket: t })).toBe(4401) // used
    // No ticket without the token in the header.
    expect((await json(null, '/api/ws-ticket', {})).status).toBe(401)
  })
})

describe('turning phone access off', () => {
  it('removes only the serve rule the app made; another rule is never touched', async () => {
    await start()
    const ruleCalls = (): string[][] => calls.filter((c) => c[0] === 'serve' && c[1] !== 'status')
    expect(ruleCalls()).toHaveLength(1) // the app's rule was added
    const st = await phone.stop()
    expect(st.running).toBe(false)
    expect(ruleCalls().at(-1)).toEqual(serveOffArgs(8444))
    expect(st.serveRule).toBeUndefined()
    // The other app's rule on 443 is still there.
    expect((await phone.tailscale.status(443, 3000)).serve).toBe('on')
    // Off again: nothing recorded, so nothing is removed (not even a matching rule).
    const before = ruleCalls().length
    await phone.stop()
    expect(ruleCalls()).toHaveLength(before)
    expect(settings.enabled).toBe(false)
    await expect(raw('GET', '/')).rejects.toThrow()
  })

  it('a matching rule that was already there (not made by the app): used, never recorded or removed', async () => {
    h = await chatHarness('phone-server-premade')
    const store = new JsonStore<PhoneFile>(
      join(h.dataDir, 'phone.json'),
      [h.dataDir],
      emptyPhoneFile
    )
    calls = []
    settings = { ...DEFAULT_PHONE, port: 0 }
    phone = new PhoneService({
      store,
      settings: () => settings,
      saveSettings: async (n) => {
        settings = { ...n }
      },
      call: callAsPhone,
      image: async () => undefined,
      upload: async () => null,
      layer: async () => null,
      copy: async () => null,
      web,
      webAppFile: join(h.dir, 'missing.html'),
      // Exactly the rule the app would make (same port, same target), added by someone else.
      tailscale: fakeTailscale({ existing: { '8444': 'http://127.0.0.1:0' }, calls }),
      keys: testKeyBox(),
      appVersion: '0.6.0',
      fixtures: true,
      scrub: () => ({ hide: [] })
    })
    const st = await phone.start()
    expect(st.running).toBe(true)
    expect(st.error).toBeUndefined()
    expect(st.serveRule).toBeUndefined()
    await phone.stop()
    await phone.shutdown()
    expect(calls.filter((c) => c[0] === 'serve' && c[1] !== 'status')).toEqual([])
    expect((await phone.tailscale.status(8444, 0)).serve).toBe('on')
  })

  it('a rule already on the app’s port that isn’t the app’s: phone access starts, the rule is kept', async () => {
    h = await chatHarness('phone-server-busy')
    const store = new JsonStore<PhoneFile>(
      join(h.dataDir, 'phone.json'),
      [h.dataDir],
      emptyPhoneFile
    )
    calls = []
    settings = { ...DEFAULT_PHONE, port: 0 }
    phone = new PhoneService({
      store,
      settings: () => settings,
      saveSettings: async (n) => {
        settings = { ...n }
      },
      call: callAsPhone,
      image: async () => undefined,
      upload: async () => null,
      layer: async () => null,
      copy: async () => null,
      web,
      webAppFile: join(h.dir, 'missing.html'),
      tailscale: fakeTailscale({ existing: { '8444': 'http://127.0.0.1:9999' }, calls }),
      keys: testKeyBox(),
      appVersion: '0.6.0',
      fixtures: true,
      scrub: () => ({ hide: [] })
    })
    const st = await phone.start()
    expect(st.error).toMatch(/is used by another app/)
    expect(st.serveRule).toBeUndefined()
    await phone.stop()
    expect(calls.filter((c) => c.at(-1) === 'off')).toEqual([])
    expect((await phone.tailscale.status(8444, 9999)).serve).toBe('on')
  })
})

describe('secrets in a chat never reach the phone', () => {
  beforeEach(() => start())

  it('Bearer, api_key=, key= and token= values in a PC chat are masked in the phone’s answers', async () => {
    const token = await pair()
    const s = h.chat.createSession()
    const secret =
      'Use Bearer abcdefghijklmnopqrst and api_key=ABCDEFGHIJKLMNOPQR and token=zyxwvutsrqponm1234 and password: Hunter2Hunter2'
    await h.chat.send(s.id, h.draft(secret))
    await h.idle(s.id)
    const view = (await rpc(token, 'openChat', s.id)).body.toString('utf8')
    for (const leak of [
      'abcdefghijklmnopqrst',
      'ABCDEFGHIJKLMNOPQR',
      'zyxwvutsrqponm1234',
      'Hunter2Hunter2'
    ])
      expect(view).not.toContain(leak)
    expect(view).toContain('Bearer …')
  })
})

describe('the scrubber', () => {
  it('drops path fields, replaces paths and folders in text, masks keys; keeps ids and lineage', async () => {
    const { toPhone, phoneError } = await import('../src/main/phone/scrub')
    const o = { hide: ['D:\\Pics\\Studio'] }
    const out = toPhone(
      {
        id: 'a1',
        path: 'C:\\Users\\sam\\AppData\\Roaming\\ImageStudio\\uploads\\a.png',
        lineage: { path: ['a', 'b'] },
        note: 'Saved to D:\\Pics\\Studio\\fox.png and \\\\nas\\share\\x.png',
        error: 'Bad key sk-proj-abcdefgh12345678',
        bytes: new Uint8Array([1, 2]),
        when: new Date(0)
      },
      o
    ) as Record<string, unknown>
    expect(out).not.toHaveProperty('path')
    expect(out).not.toHaveProperty('bytes')
    expect(out.lineage).toEqual({ path: ['a', 'b'] })
    expect(out.note).toBe('Saved to (a folder on the PC) and (a folder on the PC)')
    expect(out.error).toBe('Bad key (a key)')
    expect(out.when).toBe('1970-01-01T00:00:00.000Z')
    expect(phoneError(new Error('Couldn’t read C:\\Users\\sam\\x.json'), o)).toBe(
      'Couldn’t read (a folder on the PC)'
    )
  })

  it('never sends an approved folder’s id, at any depth, whatever it holds (Codex round 3 of 1.12.0)', async () => {
    const { toPhone } = await import('../src/main/phone/scrub')
    const out = toPhone(
      {
        id: 'm1',
        folderId: 42,
        items: [
          {
            type: 'tool',
            file: { tool: 'read', folder: 'Art', folderId: 'f-123', names: ['a.txt'] }
          }
        ]
      },
      { hide: [] }
    )
    expect(JSON.stringify(out)).not.toContain('folderId')
    expect(JSON.stringify(out)).not.toContain('f-123')
    expect(out).toEqual({
      id: 'm1',
      items: [{ type: 'tool', file: { tool: 'read', folder: 'Art', names: ['a.txt'] } }]
    })
  })
})

describe('the PC’s phone settings reach a connected phone', () => {
  beforeEach(() => start())

  it('turning push alerts on or off on the PC tells connected phones to check again', async () => {
    const token = await pair()
    const t = ((await json(token, '/api/ws-ticket', {})).json() as { ticket: string }).ticket
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/ws`, {
      headers: { Origin: `http://127.0.0.1:${port}` }
    })
    const events: { type: string; channel?: string }[] = []
    ws.on('message', (d) => events.push(JSON.parse(String(d))))
    await new Promise((r) => ws.once('open', r))
    ws.send(JSON.stringify({ type: 'auth', ticket: t }))
    await until(
      "expect(events.some((e) => e.type === 'ready')).toBe(true)",
      () => expect(events.some((e) => e.type === 'ready')).toBe(true),
      pushed(events)
    )
    await phone.update({ push: true })
    await until(
      "expect(events.some((e) => e.type === 'event' && e.channel === 'policy')).toBe(true)",
      () => expect(events.some((e) => e.type === 'event' && e.channel === 'policy')).toBe(true),
      pushed(events)
    )
    ws.close()
  })
})

describe('review round 2', () => {
  beforeEach(() => start())

  const ticketOf = async (token: string): Promise<string> =>
    ((await json(token, '/api/ws-ticket', {})).json() as { ticket: string }).ticket
  const socket = async (token: string): Promise<{ ws: WebSocket; events: { type: string }[] }> => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/ws`, {
      headers: { Origin: `http://127.0.0.1:${port}` }
    })
    const events: { type: string }[] = []
    ws.on('message', (d) => events.push(JSON.parse(String(d))))
    await new Promise((r) => ws.once('open', r))
    // A watch sent before signing in is ignored (not a failed sign-in).
    ws.send(JSON.stringify({ type: 'watch', sessionId: null, n: 8 }))
    ws.send(JSON.stringify({ type: 'auth', ticket: await ticketOf(token) }))
    await until(
      "expect(events.some((e) => e.type === 'ready')).toBe(true)",
      () => expect(events.some((e) => e.type === 'ready')).toBe(true),
      pushed(events)
    )
    return { ws, events }
  }

  it('short labelled secrets are masked too; a message starting with a path keeps its text', async () => {
    const token = await pair()
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('C:\\Users\\sam\\x.png password=abc123 secret: s3 api_key=k1'))
    await h.idle(s.id)
    const view = (await rpc(token, 'openChat', s.id)).json() as { messages: Message[] }
    const user = view.messages.find((m) => m.role === 'user')!
    expect(typeof user.text).toBe('string')
    expect(user.text).toContain('(a folder on the PC)')
    for (const leak of ['abc123', 's3', 'k1', 'sam']) expect(user.text).not.toContain(leak)
  })

  it('a download’s file name is a fixed one (an image’s own name never goes in a header)', async () => {
    const token = await pair()
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red fox'))
    await h.idle(s.id)
    const a = h.db.assets.list()[0]
    h.db.assets.put({ ...a, name: 'Bearer abcdefghijklmnopqrst' })
    const dl = await raw('GET', `/api/image/${a.id}/download`, {
      headers: { Authorization: `Bearer ${token}` }
    })
    expect(String(dl.headers['content-disposition'])).toMatch(
      /^attachment; filename="image-[A-Za-z0-9-]{1,8}\.[a-z]+"$/
    )
  })

  it('read-only refuses renaming the phone and turning push alerts on or off', async () => {
    const token = await pair()
    await phone.update({ readOnly: true, push: true })
    expect((await json(token, '/api/rename-device', { name: 'x' })).status).toBe(403)
    expect((await json(token, '/api/push/unsubscribe', {})).status).toBe(403)
    expect((await json(token, '/api/push/subscribe', { subscription: {} })).status).toBe(403)
  })

  it('two tabs of one phone: one hiding doesn’t stop the other watching', async () => {
    const token = await pair()
    const device = phone.registry.list()[0].id
    const s = h.chat.createSession()
    const a = await socket(token)
    const b = await socket(token)
    a.ws.send(JSON.stringify({ type: 'watch', sessionId: s.id }))
    b.ws.send(JSON.stringify({ type: 'watch', sessionId: s.id }))
    // Both tabs' watches are in place (each acknowledged) before one stops.
    await until(
      'both tabs’ watches to be acknowledged',
      () => {
        expect(a.events).toContainEqual({ type: 'watching', sessionId: s.id })
        expect(b.events).toContainEqual({ type: 'watching', sessionId: s.id })
      },
      pushed(a.events),
      pushed(b.events)
    )
    expect(phone.isWatching(device, s.id)).toBe(true)
    a.ws.send(JSON.stringify({ type: 'watch', sessionId: null }))
    // The PC has taken tab a's "stopped watching" (its answer), and still watches for b.
    await until(
      'tab a’s stop to be acknowledged',
      () => expect(a.events).toContainEqual({ type: 'watching', sessionId: null }),
      pushed(a.events)
    )
    expect(phone.isWatching(device, s.id)).toBe(true)
    b.ws.send(JSON.stringify({ type: 'watch', sessionId: null }))
    await until(
      'expect(phone.isWatching(device, s.id)).toBe(false)',
      () => expect(phone.isWatching(device, s.id)).toBe(false),
      pushed(a.events),
      pushed(b.events)
    )
    a.ws.close()
    b.ws.close()
  })
})

describe('review round 3', () => {
  beforeEach(() => start())

  it('read-only: the push key isn’t given out (getting it may make the PC’s push keys)', async () => {
    const token = await pair()
    await phone.update({ readOnly: true, push: true })
    expect((await json(token, '/api/push/key', {})).status).toBe(403)
    await phone.update({ readOnly: false })
    expect((await json(token, '/api/push/key', {})).status).toBe(200)
  })

  it('a watch is acknowledged (by its number) only once it’s in place', async () => {
    const token = await pair()
    const device = phone.registry.list()[0].id
    const s = h.chat.createSession()
    const ticket = ((await json(token, '/api/ws-ticket', {})).json() as { ticket: string }).ticket
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/ws`, {
      headers: { Origin: `http://127.0.0.1:${port}` }
    })
    const events: { type: string; sessionId?: string | null }[] = []
    ws.on('message', (d) => {
      const ev = JSON.parse(String(d)) as { type: string; sessionId?: string | null }
      // When the phone hears it, the PC is already watching for it.
      if (ev.type === 'watching' && ev.sessionId) expect(phone.isWatching(device, s.id)).toBe(true)
      events.push(ev)
    })
    await new Promise((r) => ws.once('open', r))
    ws.send(JSON.stringify({ type: 'auth', ticket }))
    await until(
      "expect(events.some((e) => e.type === 'ready')).toBe(true)",
      () => expect(events.some((e) => e.type === 'ready')).toBe(true),
      pushed(events)
    )
    ws.send(JSON.stringify({ type: 'watch', sessionId: s.id, n: 7 }))
    await until(
      "expect(events).toContainEqual({ type: 'watching', sessionId: s.id, n: 7 })",
      () => expect(events).toContainEqual({ type: 'watching', sessionId: s.id, n: 7 }),
      pushed(events)
    )
    ws.send(JSON.stringify({ type: 'watch', sessionId: null, n: 8 }))
    await until(
      "expect(events).toContainEqual({ type: 'watching', sessionId: null, n: 8 })",
      () => expect(events).toContainEqual({ type: 'watching', sessionId: null, n: 8 }),
      pushed(events)
    )
    ws.close()
  })
})
