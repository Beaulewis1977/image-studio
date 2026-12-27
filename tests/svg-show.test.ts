// Which SVGs are drawn live (1.14.0): only those under the limits whose test
// draw finished in time. Any other is kept as it is and shows the app's own
// "Too complex to preview" picture. The hidden window is a fake here.

import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage } from '../src/shared/chat'
import type { TestDraw } from '../src/main/media/svg-tiles'
import type { GalleryCard } from '../src/shared/gallery'
import { imageFacts } from '../src/main/chat/context'
import { GalleryService } from '../src/main/gallery/service'
import { ThumbnailService } from '../src/main/gallery/thumbs'
import { encodePng } from '../src/main/fixtures/png'
import { phoneImage } from '../src/main/phone/image'
import { thumbSrc } from '../src/renderer/src/lib/gallery-grid'
import { FREEZE_SVG } from '../tools/fake-openai/freeze-svg'
import { chatHarness, type ChatHarness } from './chat-harness'

const electron = vi.hoisted(() => ({
  protocols: new Map<string, (req: Request) => Promise<Response>>()
}))
vi.mock('electron', () => ({
  protocol: {
    registerSchemesAsPrivileged: () => undefined,
    handle: (scheme: string, fn: (req: Request) => Promise<Response>) =>
      electron.protocols.set(scheme, fn)
  }
}))

import { handleAssetProtocol } from '../src/main/services/asset-protocol'
import { sanitizeSvg } from '../src/main/media/svg-safe'
import { SVG_CHECK, SvgShow, TOO_COMPLEX_SVG, testSize } from '../src/main/media/svg-show'

let h: ChatHarness
let answer: () => Promise<TestDraw>
let drew: { svg: string; width: number; height: number }[]
let tried: { svg: string; width: number; height: number; times: number[]; limit: number }[]
let show: SvgShow
beforeEach(() => {
  tried = []
  drew = []
  answer = async () => ({ state: 'ok', png: new Uint8Array([1]) })
  show = new SvgShow({
    testDraw: (svg, width, height, times, limit) => {
      tried.push({ svg, width, height, times, limit })
      return answer()
    },
    draw: async (svg, width, height) => {
      drew.push({ svg, width, height })
      return encodePng(width, height, () => [9, 9, 9, 255])
    },
    asset: (id) => h.db.assets.get(id),
    record: (id, found) => void h.db.assets.put({ ...h.db.assets.get(id)!, ...found })
  })
})
afterEach(() => h?.close())

const serve = async (url: string): Promise<Response> => {
  handleAssetProtocol(
    (id) => h.images.fileOf(id),
    (id, bytes, px) => show.forShow(id, bytes, px),
    async () => null
  )
  return electron.protocols.get('studio-asset')!(new Request(url))
}
const saveSvg = (svg: string) =>
  h.images.save({
    bytes: new TextEncoder().encode(svg),
    mime: 'image/svg+xml',
    sessionId: null,
    messageId: null,
    n: 1,
    prompt: 'a drawing'
  })
const CIRCLE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><circle r="9"/></svg>'

describe('an SVG from OpenAI’s image API', () => {
  it('the measured freeze file is kept, whole, and never drawn live', async () => {
    h = await chatHarness('svg-freeze', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 1 } }
    })
    h.key.value = 'sk-fake-svg_heavy-svgsvg0001'
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a logo', {
        mode: 'direct',
        imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' },
        image: {
          ...h.draft('').image,
          size: '1024x1024',
          quality: 'low',
          format: 'svg',
          count: 1,
          extras: { moderation: 'auto', svgModel: 'gpt-6.2-sol' }
        }
      })
    )
    const a = (await h.idle(s.id)).filter((m: Message) => m.role === 'assistant').at(-1)!
    expect(a.status).toBe('done')
    const id = (a.items!.find((i) => i.type === 'image') as ReplyImage).assetId!
    // Paid for: saved, all of it.
    const file = await readFile(h.db.assets.get(id)!.path, 'utf8')
    expect(file).toContain(FREEZE_SVG.slice(FREEZE_SVG.indexOf('<defs>')))
    for (const at of ['', '/thumb-256', '/thumb-512']) {
      const res = await serve(`studio-asset://${id}${at}`)
      expect(res.status).toBe(200)
      expect(await res.text()).toBe(TOO_COMPLEX_SVG)
    }
    // Refused by counting: never even tried.
    expect(tried).toHaveLength(0)
    expect(h.db.assets.get(id)!.svgDrawn).toMatchObject({ check: SVG_CHECK, ok: false })
    // The file is as it was.
    expect(await readFile(h.db.assets.get(id)!.path, 'utf8')).toBe(file)
  })
})

describe('any saved SVG', () => {
  it('is tried once, then drawn: cleaned, at its own shape', async () => {
    h = await chatHarness('svg-show-ok')
    const a = await saveSvg(CIRCLE)
    // Saved before SVGs were cleaned: what's shown is cleaned all the same.
    await writeFile(a.path, CIRCLE.replace('<circle', '<script>alert(1)</script><circle'))
    const first = await (await serve(`studio-asset://${a.id}`)).text()
    // It has no size of its own: it's served with one, or it would show tiny.
    const sized = CIRCLE.replace('<svg', '<svg width="1024" height="512"')
    expect(first).toBe(sized)
    // A card's preview is as big as any image's.
    expect(await (await serve(`studio-asset://${a.id}/thumb-512`)).text()).toBe(
      CIRCLE.replace('<svg', '<svg width="512" height="256"')
    )
    const own = await saveSvg(CIRCLE.replace('<svg', '<svg width="40"'))
    expect(await (await serve(`studio-asset://${own.id}`)).text()).toMatch(/^<svg width="40" xmlns/)
    expect(tried[0]).toEqual({ svg: CIRCLE, width: 1024, height: 512, times: [0], limit: 10_000 })
    expect(tried).toHaveLength(2)
  })

  it('one whose test draw doesn’t finish shows the notice, and isn’t tried again', async () => {
    h = await chatHarness('svg-show-heavy')
    const a = await saveSvg(CIRCLE)
    answer = async () => ({ state: 'heavy' })
    expect(await (await serve(`studio-asset://${a.id}`)).text()).toBe(TOO_COMPLEX_SVG)
    expect(await (await serve(`studio-asset://${a.id}`)).text()).toBe(TOO_COMPLEX_SVG)
    expect(tried).toHaveLength(1)
    // Its file changed (Locate…, an outside editor): tried again.
    await writeFile(a.path, CIRCLE.replace('r="9"', 'r="8"'))
    answer = async () => ({ state: 'ok', png: new Uint8Array([1]) })
    expect(await (await serve(`studio-asset://${a.id}`)).text()).toContain('r="8"')
    expect(tried).toHaveLength(2)
  })

  it('an OK from before the limits changed isn’t trusted: checked once more, then remembered', async () => {
    h = await chatHarness('svg-show-recheck')
    const a = await saveSvg(FREEZE_SVG)
    const sha256 = createHash('sha256')
      .update(sanitizeSvg(await readFile(a.path))!.svg)
      .digest('hex')
    // As the first draft of 1.14.0 recorded it.
    h.db.assets.put({ ...h.db.assets.get(a.id)!, svgDrawn: { check: 1, sha256, ok: true } })
    expect(await (await serve(`studio-asset://${a.id}`)).text()).toBe(TOO_COMPLEX_SVG)
    expect(h.db.assets.get(a.id)!.svgDrawn).toEqual({ check: SVG_CHECK, sha256, ok: false })
    const fine = await saveSvg(CIRCLE)
    for (let i = 0; i < 2; i++) await serve(`studio-asset://${fine.id}`)
    expect(tried).toHaveLength(1)
  })

  it('one that isn’t drawn can’t be attached: the window would copy the notice', async () => {
    h = await chatHarness('svg-show-attach')
    const a = await saveSvg(CIRCLE)
    answer = async () => ({ state: 'heavy' })
    await serve(`studio-asset://${a.id}`)
    const png = encodePng(200, 100, () => [9, 9, 9, 255])
    await expect(h.uploads.addCopy(a.id, png, ['png'])).rejects.toThrow(/too complex to draw/)
  })

  it('one a browser can’t read is served as it was (it shows nothing)', async () => {
    h = await chatHarness('svg-show-unreadable')
    const a = await saveSvg(CIRCLE)
    answer = async () => ({ state: 'unreadable' })
    expect(await (await serve(`studio-asset://${a.id}`)).text()).toContain('<circle r="9"/>')
    expect(await show.check(CIRCLE)).toEqual({ state: 'unreadable' })
    expect(h.db.assets.get(a.id)!.svgDrawn).toMatchObject({ ok: true })
  })

  it('the window never gets an SVG to decode: a PNG the hidden window drew, or nothing', async () => {
    h = await chatHarness('svg-show-pixels', {}, { svgPixels: (id, b) => show.pixels(id, b) })
    const a = await saveSvg(CIRCLE)
    // Checked first, though it was never shown; then drawn at its own size.
    const png = (await h.chat.imageBytes(a.id))!
    expect(tried).toHaveLength(1)
    expect(drew).toEqual([{ svg: CIRCLE, width: 200, height: 100 }])
    expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
    // It's the copy that's attached.
    expect((await h.uploads.addCopy(a.id, png, ['png'])).asset).toMatchObject({
      format: 'png',
      width: 200,
      height: 100
    })
    // Any other image goes as it is.
    const photo = encodePng(8, 8, () => [1, 2, 3, 255])
    const p = await h.images.save({
      bytes: photo,
      mime: 'image/png',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'p'
    })
    expect([...(await h.chat.imageBytes(p.id))!]).toEqual([...photo])
    // Over the limits, or its test draw failed: refused, nothing drawn.
    const heavy = await saveSvg(FREEZE_SVG)
    await expect(h.chat.imageBytes(heavy.id)).rejects.toThrow(/too complex to draw/)
    answer = async () => ({ state: 'heavy' })
    const slow = await saveSvg(CIRCLE.replace('r="9"', 'r="7"'))
    await expect(h.chat.imageBytes(slow.id)).rejects.toThrow(/too complex to draw/)
    // Drawing it failed (the window closed, it took too long): refused.
    answer = async () => ({ state: 'ok', png: new Uint8Array([1]) })
    const other = await saveSvg(CIRCLE.replace('r="9"', 'r="6"'))
    show = new SvgShow({
      ...show['d'],
      draw: async () => {
        throw new Error('Drawing the SVG took too long.')
      }
    })
    await expect(h.chat.imageBytes(other.id)).rejects.toThrow(/took too long/)
    expect(drew).toHaveLength(1)
  })

  it('one saved before its size was kept: its PNG copy and a mask painted on it are taken', async () => {
    h = await chatHarness('svg-show-nosize', {}, { svgPixels: (id, b) => show.pixels(id, b) })
    const mask = (w: number, hgt: number) => encodePng(w, hgt, (x) => [0, 0, 0, x ? 255 : 0])
    for (const [tag, width, height] of [
      ['width="2in" height="3in"', 192, 288],
      // It says no size at all: drawn, and checked, as the app shows it.
      ['', 1024, 1024]
    ] as const) {
      const a = await saveSvg(
        `<svg xmlns="http://www.w3.org/2000/svg" ${tag}><circle r="9"/></svg>`
      )
      h.db.assets.put({ ...h.db.assets.get(a.id)!, width: undefined, height: undefined })
      const png = (await h.chat.imageBytes(a.id))!
      expect(drew.at(-1)).toMatchObject({ width, height })
      expect((await h.uploads.addCopy(a.id, png, ['png'])).asset).toMatchObject({ width, height })
      expect(await h.uploads.saveLayer('mask', a.id, mask(width, height))).toMatchObject({
        layerFor: a.id,
        width,
        height
      })
      // Any other size is still refused.
      const wrong = encodePng(100, 100, () => [9, 9, 9, 255])
      await expect(h.uploads.addCopy(a.id, wrong, ['png'])).rejects.toThrow(/isn’t the same size/)
      await expect(h.uploads.saveLayer('mask', a.id, mask(100, 100))).rejects.toThrow(
        `but the image is ${width}×${height}`
      )
    }
    // What an attachment's check read from the file never overrules what was drawn.
    const b = await saveSvg(CIRCLE)
    h.db.assets.put({ ...h.db.assets.get(b.id)!, width: 100, height: 100 })
    await h.uploads.refreshFacts(b.id)
    const drawn = (await h.chat.imageBytes(b.id))!
    expect((await h.uploads.addCopy(b.id, drawn, ['png'])).asset).toMatchObject({
      width: 100,
      height: 100
    })
  })

  it('the phone gets the same checked PNG to copy or paint on, never the SVG', async () => {
    h = await chatHarness('svg-show-phone')
    const get = phoneImage({
      fileOf: (id) => h.images.fileOf(id),
      thumb: async () => null,
      show,
      nameOf: (id) => h.db.assets.get(id)?.name
    })
    const a = await saveSvg(CIRCLE)
    const px = (await get(a.id, 'pixels'))!
    expect(px.type).toBe('image/png')
    expect([...px.body.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47])
    expect(drew).toEqual([{ svg: CIRCLE, width: 200, height: 100 }])
    // To look at: the SVG, as before.
    expect((await get(a.id, 'full'))!.type).toBe('image/svg+xml')
    const heavy = await saveSvg(FREEZE_SVG)
    await expect(get(heavy.id, 'pixels')).rejects.toThrow(/too complex/)
    expect(drew).toHaveLength(1)
    // Any other image: its own file.
    const photo = encodePng(8, 8, () => [1, 2, 3, 255])
    const p = await h.images.save({
      bytes: photo,
      mime: 'image/png',
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: 'p'
    })
    expect([...(await get(p.id, 'pixels'))!.body]).toEqual([...photo])
  })

  it('one that couldn’t be tried isn’t shown and nothing is recorded: tried again next time', async () => {
    h = await chatHarness('svg-show-later')
    const a = await saveSvg(CIRCLE)
    answer = async () => {
      throw new Error('The app is closing.')
    }
    expect((await serve(`studio-asset://${a.id}`)).status).toBe(404)
    expect(h.db.assets.get(a.id)!.svgDrawn).toBeUndefined()
    answer = async () => ({ state: 'ok', png: new Uint8Array([1]) })
    expect((await serve(`studio-asset://${a.id}`)).status).toBe(200)
  })

  it('an animated one is tried at three moments; asked for twice at once, it’s tried once', async () => {
    h = await chatHarness('svg-show-anim')
    const a = await saveSvg(
      CIRCLE.replace('/></svg>', '><animate attributeName="r" to="1" dur="3s"/></circle></svg>')
    )
    await Promise.all([serve(`studio-asset://${a.id}`), serve(`studio-asset://${a.id}/thumb-256`)])
    expect(tried.map((t) => t.times)).toEqual([[0, 1000, 2000]])
  })
})

describe('an animated SVG', () => {
  const MOVES = CIRCLE.replace(
    '/></svg>',
    '><animate attributeName="r" to="1" dur="3s"/></circle></svg>'
  )
  const PICTURE = new Uint8Array([7, 7, 7])
  const thumbs = (still = (id: string, bytes: Uint8Array) => show.still(id, bytes)) => {
    const made: { bytes: Uint8Array; mime: string }[] = []
    const t = new ThumbnailService({
      dataDir: h.dataDir,
      fileOf: (id) => h.images.fileOf(id),
      asset: (id) => h.db.assets.get(id),
      assets: () => h.db.assets.list(),
      svgStill: still,
      render: async (bytes, mime) => {
        made.push({ bytes, mime })
        return new Uint8Array([1])
      },
      readFile: async (p) => new Uint8Array(await readFile(p)),
      onFileState: () => undefined
    })
    return { t, made }
  }

  it('is recorded as one that moves (so it can be paused), and the chat model is told', async () => {
    h = await chatHarness('svg-moves')
    const a = await saveSvg(MOVES)
    expect(a).toMatchObject({ animated: true, durationMs: 3000 })
    expect(imageFacts(a)).toBe('animated SVG, 3 s, 200×100')
    expect((await saveSvg(CIRCLE)).animated).toBeUndefined()
    // One saved before 1.14.0: recorded when it's first shown.
    h.db.assets.put({ ...a, animated: undefined, durationMs: undefined })
    await serve(`studio-asset://${a.id}`)
    expect(h.db.assets.get(a.id)).toMatchObject({ animated: true, durationMs: 3000 })
  })

  it('from before 1.14.0: its first thumbnail is a still one, and says so from then on', async () => {
    h = await chatHarness('svg-older')
    answer = async () => ({ state: 'ok', png: PICTURE })
    const { t, made } = thumbs()
    const old = async (svg: string): Promise<string> => {
      const a = await saveSvg(svg)
      h.db.assets.put({ ...a, animated: undefined, durationMs: undefined, svgDrawn: undefined })
      return a.id
    }
    const gallery = new GalleryService({ db: h.db })
    const card = (id: string): GalleryCard => gallery.query({}).cards.find((c) => c.id === id)!
    const moves = await old(MOVES)
    const still = await old(CIRCLE)
    // Neither is known yet: the gallery asks for the still one, never the SVG.
    for (const id of [moves, still]) expect(thumbSrc(card(id), 256)).toMatch(/thumb-256/)
    expect(await t.get(moves, 256)).toMatch(/\.webp$/)
    expect(made).toEqual([{ bytes: PICTURE, mime: 'image/png' }])
    expect(await t.get(still, 256)).toBeNull()
    // Each tried once, and recorded.
    expect(tried).toHaveLength(2)
    expect(h.db.assets.get(moves)).toMatchObject({ animated: true, svgDrawn: { ok: true } })
    expect(card(moves)).toMatchObject({ animated: true })
    expect(thumbSrc(card(moves), 256)).toMatch(/thumb-256/)
    // Known not to move: drawn live, sharp.
    expect(thumbSrc(card(still), 256)).toBe(`studio-asset://${still}`)
    expect(await t.get(still, 256)).toBeNull()
    expect(tried).toHaveLength(2)
    // Asked for as a thumbnail with no still one made: never served moving.
    expect((await serve(`studio-asset://${moves}/thumb-256`)).status).toBe(404)
    expect((await serve(`studio-asset://${still}/thumb-256`)).status).toBe(200)
    expect((await serve(`studio-asset://${moves}`)).status).toBe(200)
  })

  it('a cached thumbnail from before the limits changed isn’t served until it’s checked again', async () => {
    h = await chatHarness('svg-still-older')
    answer = async () => ({ state: 'ok', png: PICTURE })
    // Its picture made and cached by an earlier check, which let it through.
    const before = thumbs(async () => PICTURE)
    const older = async (svg: string): Promise<string> => {
      const a = await saveSvg(svg)
      expect(await before.t.get(a.id, 256)).toMatch(/\.webp$/)
      const sha256 = createHash('sha256')
        .update(sanitizeSvg(await readFile(a.path))!.svg)
        .digest('hex')
      h.db.assets.put({ ...h.db.assets.get(a.id)!, svgDrawn: { check: 1, sha256, ok: true } })
      return a.id
    }
    // 600 copies of one that moves: over today's limit of 500 animations.
    const many = await older(
      MOVES.replace('<circle', '<defs><circle id="c"')
        .replace('</circle>', '</circle></defs>')
        .replace('</svg>', `${'<use href="#c"/>'.repeat(600)}</svg>`)
    )
    const fine = await older(MOVES)
    const { t, made } = thumbs()
    const tile = async (id: string): Promise<string> => {
      handleAssetProtocol(
        (x) => h.images.fileOf(x),
        (x, bytes, px) => show.forShow(x, bytes, px),
        (x, size) => t.get(x, size)
      )
      const res = await electron.protocols.get('studio-asset')!(
        new Request(`studio-asset://${id}/thumb-256`)
      )
      return res.headers.get('content-type') === 'image/webp' ? 'thumbnail' : res.text()
    }
    // The second time too: what's recorded by then says no.
    for (let i = 0; i < 2; i++) expect(await tile(many)).toBe(TOO_COMPLEX_SVG)
    expect(h.db.assets.get(many)!.svgDrawn).toMatchObject({ check: SVG_CHECK, ok: false })
    expect(made).toHaveLength(0)
    // One that passes keeps its thumbnail, checked once.
    for (let i = 0; i < 2; i++) expect(await tile(fine)).toBe('thumbnail')
    expect(h.db.assets.get(fine)!.svgDrawn).toMatchObject({ check: SVG_CHECK, ok: true })
    expect(tried).toHaveLength(1)
    expect(t.stats.served).toBe(1)
  })

  it('has a still thumbnail, its first frame; another SVG none; a heavy one none', async () => {
    h = await chatHarness('svg-still')
    answer = async () => ({ state: 'ok', png: PICTURE })
    const { t, made } = thumbs()
    expect(await t.get((await saveSvg(MOVES)).id, 512)).toMatch(/\.webp$/)
    expect(made).toEqual([{ bytes: PICTURE, mime: 'image/png' }])
    expect(tried[0].times[0]).toBe(0)
    expect(await t.get((await saveSvg(CIRCLE)).id, 512)).toBeNull()
    answer = async () => ({ state: 'heavy' })
    expect(await t.get((await saveSvg(MOVES.replace('9', '8'))).id, 512)).toBeNull()
    expect(made).toHaveLength(1)
  })
})

it('the test draw is at most 1024 px on its longest side, whatever size the SVG says', () => {
  const at = (attrs: string) => testSize(`<svg ${attrs}></svg>`)
  expect(at('width="90000" height="30"')).toEqual({ width: 1024, height: 1 })
  expect(at('viewBox="0 0 1 2"')).toEqual({ width: 512, height: 1024 })
  expect(at('')).toEqual({ width: 1024, height: 1024 })
})
