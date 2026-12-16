// Browser test, end to end: the real phone web app (built from
// src/renderer/mobile.html into a temp folder), served by the real phone
// server, over the real IPC handlers and chat service against the fake
// OpenAI server, in Chromium at a phone's size with touch. A fake Tailscale;
// no real API, no push service. Pairing by the QR code's link, a chat sent
// from the phone (streamed, its image shown through the service worker's
// header, recorded as the phone's), the queue, a PC-only OK shown as
// "Confirm this on your PC", the same chat sent on the PC showing up on the
// phone, and read-only mode.

import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { check } from './browser/axe'
import type { Browser, BrowserContext, Page } from 'playwright'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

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

import { DEFAULT_PHONE, type PhoneSettings } from '../src/shared/phone'
import { DEFAULT_PROVIDER_SPENDING } from '../src/shared/types'
import { JsonStore } from '../src/main/core/json-store'
import { callAsPhone } from '../src/main/ipc-guard'
import { registerIpc, type IpcDeps } from '../src/main/ipc'
import { registerGalleryIpc, type GalleryIpcDeps } from '../src/main/gallery/ipc'
import { GalleryService } from '../src/main/gallery/service'
import { emptyPhoneFile, parsePhoneFile, type PhoneFile } from '../src/main/phone/devices'
import { PhoneService } from '../src/main/phone/service'
import { fakeTailscale } from '../src/main/phone/tailscale'
import { webAssets } from '../src/main/phone/web-assets'
import { ROOT, launchBrowser, unavailableReason } from './browser-harness'
import { chatHarness, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp, testKeyBox } from './helpers'

let h: ChatHarness
let phone: PhoneService
let settings: PhoneSettings
let browser: Browser | undefined
let outDir: string
let origin: string
/** Every image the phone asked the PC for: its id and kind (thumb-512, full…). */
const requested: [string, string][] = []

beforeAll(async () => {
  outDir = await makeTemp('phone-app-build')
  await build({
    configFile: false,
    root: resolve(ROOT, 'src/renderer'),
    logLevel: 'error',
    resolve: {
      alias: {
        '@': resolve(ROOT, 'src/renderer/src'),
        '@shared': resolve(ROOT, 'src/shared')
      }
    },
    plugins: [react(), tailwindcss()],
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: { input: resolve(ROOT, 'src/renderer/mobile.html') }
    }
  })
  h = await chatHarness('phone-app')
  const store = new JsonStore<PhoneFile>(
    join(h.dataDir, 'phone.json'),
    [h.dataDir],
    emptyPhoneFile,
    {
      parse: parsePhoneFile
    }
  )
  settings = { ...DEFAULT_PHONE, port: 0 }
  registerIpc({
    info: () => ({ version: '0.6.0' }),
    fixtures: true,
    dataDir: h.dataDir,
    logsDir: join(h.dataDir, 'logs'),
    libraryDir: () => h.library,
    settings: { value: h.settings, update: () => h.settings },
    secrets: {},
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
    gallery: new GalleryService({ db: h.db }),
    thumbs: {},
    files: {},
    trash: {},
    libraryDir: () => h.library,
    exportDeps: {},
    pickImage: async () => null,
    pickExportFolder: async () => null
  } as unknown as GalleryIpcDeps)
  const { readFile } = await import('node:fs/promises')
  phone = new PhoneService({
    store,
    settings: () => settings,
    saveSettings: async (next) => {
      settings = { ...next }
    },
    call: callAsPhone,
    image: async (id, kind) => {
      requested.push([id, kind])
      // No thumbnail worker here: thumbnails are the full image.
      const f = await h.images.fileOf(id)
      if (!f) return undefined
      return { body: await readFile(f.path), type: f.mime, name: kind }
    },
    upload: (bytes, name) => callAsPhone('attach:bytes', [bytes, name]),
    layer: (kind, id, bytes) => callAsPhone('attach:layer', [kind, id, bytes]),
    copy: (id, bytes, changes) => callAsPhone('attach:copy', [id, bytes, changes]),
    web: webAssets(outDir, () => undefined),
    webAppFile: join(outDir, 'mobile.html'),
    tailscale: fakeTailscale({}),
    keys: testKeyBox(),
    appVersion: '0.6.0',
    fixtures: true,
    scrub: () => ({ hide: [h.dataDir, h.library, h.dir] })
  })
  h.chat.onChange((c) => phone.chatChanged(c))
  h.chat.onPartial((p) => phone.partial(p))
  h.chat.onSessions(() => {
    phone.notify('sessions')
    phone.activityChanged(h.chat.activities())
  })
  await phone.start()
  origin = `http://127.0.0.1:${phone.server.address()!.port}`
  browser = await launchBrowser()
}, 180_000)

afterAll(async () => {
  await browser?.close()
  await phone?.shutdown()
  await h?.close()
  await removeTemp(outDir)
})

async function phonePage(): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser!.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
    serviceWorkers: 'allow'
  })
  const page = await ctx.newPage()
  page.setDefaultTimeout(15_000)
  return { ctx, page }
}

/** Pair a fresh phone through the QR code's link, and wait for the chats. */
async function paired(): Promise<{ ctx: BrowserContext; page: Page }> {
  const p = phone.startPairing()
  if ('error' in p) throw new Error(p.error)
  const { ctx, page } = await phonePage()
  // The QR code holds the Tailscale address; here the same page on 127.0.0.1.
  await page.goto(`${origin}/#pair=${p.code}`)
  await page.locator('[data-pair-screen]').waitFor()
  expect(await page.getByRole('textbox', { name: 'Pairing code' }).inputValue()).toBe(p.code)
  // The code is wiped from the address bar.
  expect(page.url()).not.toContain(p.code)
  await page.getByRole('button', { name: 'Pair this phone' }).click()
  await page.locator('[data-phone-chats]').waitFor()
  return { ctx, page }
}

describe('the phone app', () => {
  it('pairs, sends from the phone, streams, shows the image (token in a header only)', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const { ctx, page } = await paired()
    const urls: string[] = []
    page.on('request', (r) => urls.push(r.url()))
    try {
      await page.getByRole('button', { name: 'New chat' }).click()
      await page.locator('[data-chat]').waitFor()
      await page.getByRole('textbox', { name: 'Message' }).fill('Draw a red fox')
      await page.getByRole('button', { name: 'Send' }).click()
      await expect
        .poll(() => page.locator('[data-message="assistant"][data-status="done"]').count(), {
          timeout: 20_000
        })
        .toBe(1)
      const img = page.locator('[data-image-card="done"] img')
      await img.waitFor()
      await expect
        .poll(
          () => img.evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth),
          {
            timeout: 15_000
          }
        )
        .toBeGreaterThan(0)
      // On the PC: the message is the phone's.
      const sid = (await page.locator('[data-chat]').getAttribute('data-chat'))!
      const user = (await h.messages(sid)).find((m) => m.role === 'user')
      expect(user?.origin).toBe('phone')
      // The token never appears in an address.
      const tokens = (await ctx.storageState()).origins.flatMap((o) =>
        o.localStorage.filter((x) => x.name === 'studio.phone.token').map((x) => x.value)
      )
      expect(tokens).toHaveLength(1)
      expect(urls.some((u) => u.includes(tokens[0]))).toBe(false)
      // The reply's action icons (1.7.1): only what the phone can do (no Regenerate; Branch is allowed).
      const reply = page.locator('[data-message="assistant"]')
      expect(await reply.getByRole('button', { name: 'Regenerate' }).count()).toBe(0)
      expect(await reply.getByRole('button', { name: 'Branch' }).count()).toBe(1)
      // Image actions show on touch, without the PC's own ones.
      await page
        .locator('[data-image-card="done"]')
        .getByRole('button', { name: 'More actions' })
        .click()
      const menu = page.locator('[data-image-menu]')
      await menu.waitFor()
      expect(await menu.textContent()).not.toMatch(/Show in folder|Add to collection/)
      expect(await menu.textContent()).toMatch(/Save to phone/)
      // Show in gallery: the phone's own Gallery tab, with this image open (review 4).
      const shownId = (await h.messages(sid))
        .flatMap((m) => m.items ?? [])
        .find((i) => i.type === 'image')!
      await menu.getByRole('menuitem', { name: /Show in gallery/ }).click()
      await page
        .locator(`[data-phone-image="${(shownId as { assetId: string }).assetId}"]`)
        .waitFor()
      expect(await page.locator('[data-phone-tab="gallery"]').getAttribute('aria-current')).toBe(
        'page'
      )
      expect(await page.locator('[data-chat]').count()).toBe(0)
    } finally {
      await ctx.close()
    }
  }, 60_000)

  it('no serious accessibility problems on the phone’s screens (Phase 8, axe)', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const { ctx, page } = await paired()
    try {
      // Looks only (no new chat: the tests after this one share the PC's data).
      const problems = [...(await check(page, 'Phone chats'))]
      await page.getByRole('button', { name: 'Gallery', exact: true }).click()
      await page.getByRole('heading', { name: 'Gallery' }).waitFor()
      problems.push(...(await check(page, 'Phone gallery')))
      expect(problems, problems.join('\n')).toEqual([])
    } finally {
      await ctx.close()
    }
  })

  it('the composer’s Options fit the phone’s screen (rows wrap, nothing runs off the side)', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const { ctx, page } = await paired()
    let sid: string | null = null
    try {
      await page.getByRole('button', { name: 'New chat' }).click()
      await page.locator('[data-chat]').waitFor()
      sid = await page.locator('[data-chat]').getAttribute('data-chat')
      await page.locator('[data-composer]').getByRole('button', { name: 'Options' }).click()
      const pop = page.locator('[data-options-popover]')
      await pop.waitFor()
      await page.waitForTimeout(300)
      const r = await pop.evaluate((el) => {
        const vw = el.ownerDocument.documentElement.clientWidth
        const vh = el.ownerDocument.documentElement.clientHeight
        const box = el.getBoundingClientRect()
        // Every button and box inside stays within the popover and the screen.
        const outside = [...el.querySelectorAll('button, [role="radio"], [role="combobox"]')]
          .map((c) => c.getBoundingClientRect())
          .filter((b) => b.width > 0 && (b.right > Math.min(vw, box.right) + 1 || b.left < -1))
        return {
          vw,
          vh,
          left: box.left,
          right: box.right,
          bottom: box.bottom,
          outside: outside.length
        }
      })
      expect(r.left).toBeGreaterThanOrEqual(0)
      expect(r.right).toBeLessThanOrEqual(r.vw)
      expect(r.bottom).toBeLessThanOrEqual(r.vh)
      expect(r.outside).toBe(0)
    } finally {
      await ctx.close()
      // The empty chat it made isn't left for the next tests (their "New chat").
      if (sid) {
        h.db.sessions.remove(sid)
        phone.notify('sessions')
      }
    }
  }, 60_000)

  it('the same chat on PC and phone stays in sync; the PC’s sends show up live', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const s = h.chat.createSession()
    const { ctx, page } = await paired()
    try {
      await page.locator(`[data-phone-chat="${s.id}"]`).click()
      await page.locator(`[data-chat="${s.id}"]`).waitFor()
      await h.chat.send(s.id, h.draft('A lighthouse at dusk'))
      await expect
        .poll(() => page.locator('[data-message="assistant"][data-status="done"]').count(), {
          timeout: 20_000
        })
        .toBe(1)
      expect(await page.locator('[data-message="user"]').textContent()).toContain('lighthouse')
    } finally {
      await ctx.close()
    }
  }, 60_000)

  it('a budget’s hard stop from the phone: “Confirm this on your PC”, no button to pass it', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const before = h.settings.spending.providers.openai
    h.settings.spending.providers.openai = {
      ...DEFAULT_PROVIDER_SPENDING,
      budget: { enabled: true, usd: 0.0001, hardStop: true }
    }
    const { ctx, page } = await paired()
    const sent = h.fake.responses.bodies.length
    try {
      await page.getByRole('button', { name: 'New chat' }).click()
      await page.locator('[data-chat]').waitFor()
      await page.getByRole('textbox', { name: 'Message' }).fill('Draw a red fox')
      await page.getByRole('button', { name: 'Send' }).click()
      const waiting = page.locator('[data-queue] [data-queued="waiting"]')
      await waiting.waitFor()
      await waiting.locator('[data-pc-only]').waitFor()
      expect(await waiting.locator('[data-pc-only]').textContent()).toBe('Confirm this on your PC')
      expect(await waiting.getByRole('button', { name: 'Send anyway' }).count()).toBe(0)
      // Nothing was sent to the provider.
      expect(h.fake.responses.bodies.length).toBe(sent)
    } finally {
      h.settings.spending.providers.openai = before
      await ctx.close()
    }
  }, 60_000)

  it('while a reply works: Queue it, or Stop and send now (the queue under the composer)', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const { ctx, page } = await paired()
    const key = h.key.value
    try {
      await page.getByRole('button', { name: 'New chat' }).click()
      await page.locator('[data-chat]').waitFor()
      // This key's replies are held by the fake server until we let them go
      // (not a timer: the test can't be slower than the reply).
      h.fake.holdSlow()
      h.key.value = 'sk-fake-slow-chattestchattest01'
      const box = page.getByRole('textbox', { name: 'Message' })
      await box.fill('first')
      await page.getByRole('button', { name: 'Send' }).click()
      await page.getByRole('button', { name: 'Send now' }).waitFor()
      await box.fill('second')
      await page.getByRole('button', { name: 'More ways to send' }).click()
      await page.getByRole('menuitem', { name: /^Queue: send when the reply finishes/ }).click()
      // The queued message shows under the composer (its own change; no clock).
      const queued = page.locator('[data-queue] [data-queued]')
      await queued.first().waitFor({ timeout: 0 })
      expect(await queued.count()).toBe(1)
      await box.fill('third')
      await page.getByRole('button', { name: 'More ways to send' }).click()
      await page.getByRole('menuitem', { name: 'Stop the reply and send now' }).click()
      await expect
        .poll(() => page.locator('[data-message="assistant"][data-status="stopped"]').count(), {
          timeout: 15_000
        })
        .toBe(1)
      // The phone says it may have been charged too (1.9.2).
      expect(
        await page.locator('[data-message="assistant"] [data-status="stopped"]').textContent()
      ).toMatch(/It may have been charged\./)
      // Nothing is held now: the sent messages get their replies.
      h.key.value = key
      h.fake.releaseSlow()
      await expect
        .poll(() => page.locator('[data-message="assistant"][data-status="done"]').count(), {
          timeout: 30_000
        })
        .toBe(2)
      // The queue empties once its message is sent.
      await queued.first().waitFor({ state: 'detached', timeout: 0 })
      expect(await queued.count()).toBe(0)
    } finally {
      h.fake.releaseSlow()
      h.key.value = key
      await ctx.close()
    }
  }, 90_000)

  it('gallery → an image: favorite, its prompt, its chat; mask edit by touch (two fingers don’t paint)', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a paper boat'))
    await h.idle(s.id)
    const { ctx, page } = await paired()
    try {
      await page.locator('[data-phone-tab="gallery"]').click()
      const tile = page.locator('[data-phone-tile]').first()
      await tile.waitFor()
      const id = (await tile.getAttribute('data-phone-tile'))!
      await tile.click()
      await page.locator(`[data-phone-image="${id}"]`).waitFor()
      await page.getByRole('button', { name: 'Add to favorites' }).click()
      await expect.poll(() => h.db.assets.get(id)?.favorite).toBe(true)
      await page.getByRole('button', { name: 'Open its chat' }).click()
      // The chat the image came from.
      const chat = page.locator('[data-chat]')
      await chat.waitFor()
      expect(await chat.getAttribute('data-chat')).toBe(h.db.assets.get(id)?.sessionId)

      // Mask edit from the image card, painted with touch.
      const card = page.locator('[data-image-card="done"]').first()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: 'Mask edit…' }).click()
      const canvas = page.locator('[data-mask-canvas]')
      await canvas.waitFor()
      await expect.poll(() => canvas.getAttribute('data-changes')).toBe('0')
      // Real touches (Chrome's input, as a phone's fingers), in the canvas's own coordinates.
      const cdp = await ctx.newCDPSession(page)
      const box = (await canvas.boundingBox())!
      const at = (fx: number, fy: number, id: number) => ({
        x: box.x + box.width * fx,
        y: box.y + box.height * fy,
        id
      })
      const touch = (
        type: 'touchStart' | 'touchMove' | 'touchEnd',
        points: { x: number; y: number; id: number }[]
      ) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points })
      // Two fingers: a pinch, not paint.
      await touch('touchStart', [at(0.4, 0.5, 1)])
      await touch('touchStart', [at(0.4, 0.5, 1), at(0.6, 0.5, 2)])
      await touch('touchMove', [at(0.3, 0.5, 1), at(0.7, 0.5, 2)])
      await touch('touchEnd', [])
      expect(await canvas.getAttribute('data-changes')).toBe('0')
      // One finger: a stroke.
      await touch('touchStart', [at(0.3, 0.5, 3)])
      await touch('touchMove', [at(0.5, 0.5, 3)])
      await touch('touchMove', [at(0.7, 0.5, 3)])
      await touch('touchEnd', [])
      await expect.poll(() => canvas.getAttribute('data-changes')).toBe('1')
      const masks = h.db.assets.list().filter((x) => x.source === 'mask').length
      await page.getByRole('button', { name: 'Use this mask' }).click()
      await expect
        .poll(() => h.db.assets.list().filter((x) => x.source === 'mask').length)
        .toBe(masks + 1)
    } finally {
      await ctx.close()
    }
  }, 60_000)

  it('a large image (1.10.0) is shown smaller on the phone and says so; Save to phone stays', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a paper crane'))
    await h.idle(s.id)
    const made = h.db.assets.list().find((a) => a.sessionId === s.id && a.media !== 'video')!
    // Its record says 8K (the file itself stays the small fake one).
    h.db.assets.put({ ...made, width: 8192, height: 8192 })
    const { ctx, page } = await paired()
    try {
      await page.locator('[data-phone-tab="gallery"]').click()
      const tile = page.locator(`[data-phone-tile="${made.id}"]`)
      await tile.click()
      await page.locator(`[data-phone-image="${made.id}"]`).waitFor()
      await expect
        .poll(() => page.locator('[data-phone-smaller]').textContent())
        .toBe(
          'Shown smaller on the phone (8192×8192, 67 MP). Save it to the phone to see it full size.'
        )
      expect(await page.locator('img[data-shown-smaller]').getAttribute('src')).toMatch(
        /\/thumb-512/
      )
      expect(await page.getByRole('button', { name: 'Full size' }).count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Save to phone' }).count()).toBe(1)
      // Round 1 of the review: its full file was never asked for (not even
      // before the screen knew its size), and Copy image refuses it before
      // anything is downloaded, as on the PC.
      const full = () =>
        requested.filter(([id, k]) => id === made.id && k !== 'thumb-256' && k !== 'thumb-512')
      expect(full()).toEqual([])
      await page.getByRole('button', { name: 'Open its chat' }).click()
      const card = page.locator('[data-image-card="done"]').first()
      await card.waitFor()
      await card.getByRole('button', { name: 'Copy image' }).click()
      await expect
        .poll(() => page.getByText('This image is too large to copy as a picture').count())
        .toBe(1)
      expect(
        await page.getByText('This image is too large to copy as a picture').textContent()
      ).toBe('This image is too large to copy as a picture (8192×8192, 67 MP). Use Save to phone.')
      expect(full()).toEqual([])
      // The viewer (the real-data check found its zoom bar covering the end of
      // the note): the whole note is above the zoom bar, nothing under it.
      await card.getByRole('button', { name: 'Open full size' }).first().click()
      const note = page.locator('[data-viewer-stage] [data-large-note]')
      await note.waitFor()
      expect(await note.textContent()).toBe(
        'Shown smaller on the phone (8192×8192, 67 MP). Save it to the phone to see it full size.'
      )
      const bar = page.locator('[data-viewer-stage]').getByRole('button', { name: 'Zoom out' })
      const n = (await note.boundingBox())!
      const b = (await bar.locator('..').boundingBox())!
      const overlapX = Math.min(n.x + n.width, b.x + b.width) - Math.max(n.x, b.x)
      const overlapY = Math.min(n.y + n.height, b.y + b.height) - Math.max(n.y, b.y)
      expect(overlapX > 0 && overlapY > 0).toBe(false)
      expect(n.y + n.height).toBeLessThanOrEqual(b.y)
      expect(full()).toEqual([])
    } finally {
      await ctx.close()
    }
  }, 60_000)

  it('Copy image refuses an image whose size can’t be read, before anything is downloaded (round 2)', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a paper boat'))
    await h.idle(s.id)
    const made = h.db.assets.list().find((a) => a.sessionId === s.id && a.media !== 'video')!
    // Its record has no size (the phone can't tell whether it's large).
    const { width: _w, height: _h, ...sizeless } = made
    void _w
    void _h
    h.db.assets.put(sizeless)
    const { ctx, page } = await paired()
    try {
      await page.locator('[data-phone-tab="gallery"]').click()
      await page.locator(`[data-phone-tile="${made.id}"]`).click()
      await page.locator(`[data-phone-image="${made.id}"]`).waitFor()
      await page.getByRole('button', { name: 'Open its chat' }).click()
      const card = page.locator('[data-image-card="done"]').first()
      await card.waitFor()
      await card.getByRole('button', { name: 'Copy image' }).click()
      const said = page.getByText('This image’s size couldn’t be read')
      await expect.poll(() => said.count()).toBe(1)
      expect(await said.textContent()).toBe(
        'This image’s size couldn’t be read, so it isn’t copied (it could be too large). Use Save to phone.'
      )
      // Never its full file (only previews were asked for).
      expect(
        requested.filter(([id, k]) => id === made.id && k !== 'thumb-256' && k !== 'thumb-512')
      ).toEqual([])
    } finally {
      await ctx.close()
    }
  }, 60_000)

  it('push alerts: off on the PC says so; on, the phone offers to turn them on', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const { ctx, page } = await paired()
    try {
      await page.locator('[data-phone-tab="settings"]').click()
      const push = page.locator('[data-phone-push]')
      await push.waitFor()
      await expect.poll(() => push.textContent()).toMatch(/off on the PC/)
      await phone.update({ push: true })
      // The phone hears the change and asks the PC again.
      await page.locator('[data-phone-tab="chats"]').click()
      await page.reload()
      await page.locator('[data-phone-tab="settings"]').click()
      await expect.poll(() => push.textContent()).toMatch(/Turn on push alerts|Home Screen|blocked/)
    } finally {
      await phone.update({ push: false })
      await ctx.close()
    }
  }, 60_000)

  it('after a reconnect the open chat is loaded in full: a queued message removed meanwhile is gone', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const key = h.key.value
    const s = h.chat.createSession()
    const { ctx, page } = await paired()
    try {
      await page.locator(`[data-phone-chat="${s.id}"]`).click()
      await page.locator(`[data-chat="${s.id}"]`).waitFor()
      h.key.value = 'sk-fake-slow-chattestchattest01'
      await h.chat.send(s.id, h.draft('Draw the first one'))
      await h.chat.send(s.id, h.draft('Draw the second one'))
      await expect.poll(() => page.locator('[data-queue] [data-queued]').count()).toBe(1)
      // The phone loses the PC; meanwhile the queued message is removed on the PC.
      const port = phone.server.address()!.port
      await phone.server.stop()
      const queued = (await h.messages(s.id)).find((m) => m.status === 'queued')!
      await h.chat.removeQueued(s.id, queued.id)
      await phone.server.start(port)
      await expect
        .poll(() => page.locator('[data-queue] [data-queued]').count(), { timeout: 20_000 })
        .toBe(0)
      h.key.value = key
      await h.idle(s.id)
    } finally {
      h.key.value = key
      await ctx.close()
    }
  }, 90_000)

  it('a hidden or locked phone stops watching its chat (so its alerts aren’t held back)', async ({
    skip
  }) => {
    if (!browser) return skip(unavailableReason)
    const s = h.chat.createSession()
    const { ctx, page } = await paired()
    try {
      const device = phone.registry.list().at(-1)!.id
      await page.locator(`[data-phone-chat="${s.id}"]`).click()
      await page.locator(`[data-chat="${s.id}"]`).waitFor()
      await expect.poll(() => phone.isWatching(device, s.id)).toBe(true)
      const visibility = (state: 'hidden' | 'visible') =>
        page.evaluate((v) => {
          // Runs in the page (the test file's types have no DOM).
          const doc = (globalThis as unknown as { document: EventTarget }).document
          Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => v })
          doc.dispatchEvent(new Event('visibilitychange'))
        }, state)
      await visibility('hidden')
      await expect.poll(() => phone.isWatching(device, s.id)).toBe(false)
      await visibility('visible')
      await expect.poll(() => phone.isWatching(device, s.id)).toBe(true)
    } finally {
      await ctx.close()
    }
  }, 60_000)

  it('read-only: a banner, no New chat, and sending is refused', async ({ skip }) => {
    if (!browser) return skip(unavailableReason)
    // Its own chat with a finished reply (sent on the PC), so this test runs alone.
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a paper crane'))
    expect((await h.idle(s.id)).some((m) => m.role === 'assistant' && m.status === 'done')).toBe(
      true
    )
    const { ctx, page } = await paired()
    try {
      await phone.update({ readOnly: true })
      await page.locator('[data-read-only]').waitFor()
      await expect
        .poll(() => page.getByRole('button', { name: 'New chat', exact: true }).count())
        .toBe(0)
      // A chat's messages (1.7.1): Copy only; Branch and Edit & resend are writes the PC refuses.
      await page.locator(`[data-phone-chat="${s.id}"]`).click()
      await page.locator('[data-message="user"]').first().waitFor()
      expect(await page.locator('[data-message-actions] button').count()).toBeGreaterThan(0)
      for (const name of ['Branch', 'Edit & resend', 'Regenerate'])
        expect(await page.getByRole('button', { name }).count()).toBe(0)
      // Live, with this chat still open: the writes follow the PC's setting both ways.
      const branch = page.getByRole('button', { name: 'Branch' })
      await phone.update({ readOnly: false })
      await expect.poll(() => branch.count()).toBe(1)
      await phone.update({ readOnly: true })
      await expect.poll(() => branch.count()).toBe(0)
    } finally {
      await phone.update({ readOnly: false })
      await ctx.close()
    }
  }, 60_000)
})
