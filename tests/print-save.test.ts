// Phase 14c: Save for print. Exact pixels with the PPI in pHYs, never
// stretched, never over a file, location removed as Export does, the folder
// remembered per project, Open / Show only for files it just saved. The fake
// ffmpeg stands in for the resize; nothing here calls a real API.

import { afterEach, describe, expect, it, vi } from 'vitest'
import * as zlib from 'node:zlib'
import * as fsp from 'node:fs/promises'
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Asset } from '../src/shared/entities'
import { guidesSvg, type PrintSize } from '../src/shared/print'
import { PrintSaveService } from '../src/main/gallery/print-save'
import {
  encodePng,
  pngChunk,
  pngChunks,
  pngHeader,
  pngPixels,
  pngPpi,
  PNG_SIGNATURE
} from '../src/main/edits/png'
import { printScaleArgs } from '../src/main/media/recipe-args'
import { chatHarness, type ChatHarness } from './chat-harness'
import { FAKE_FFMPEG } from './convert-harness'

// zlib's synchronous inflate, counted (it works as usual): Save for print never inflates text chunks.
vi.mock('node:zlib', async (importOriginal) => {
  const m = await importOriginal<typeof import('node:zlib')>()
  return { ...m, inflateSync: vi.fn(m.inflateSync) }
})

// Whole-file reads, counted (they work as usual): planning reads only the header.
vi.mock('node:fs/promises', async (importOriginal) => {
  const m = await importOriginal<typeof import('node:fs/promises')>()
  return { ...m, readFile: vi.fn(m.readFile) }
})

const card: PrintSize = {
  id: 'ezra',
  name: 'Ezra card',
  unit: 'mm',
  width: 69_000,
  height: 94_000,
  ppi: 300
}

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

/** What the SVG window was asked to draw (1.14.0). */
let drawn: { svg: string; width: number; height: number; times: number[] }[] = []

interface Setup {
  h: ChatHarness
  svc: PrintSaveService
  folder: string
  opened: string[]
  shown: string[]
  picks: (string | undefined)[]
  save(bytes: Uint8Array, name: string, print?: PrintSize, mime?: string): Promise<Asset>
}

async function setup(
  name: string,
  o: { ffmpeg?: boolean; removeLocation?: boolean; metadata?: 'none' | 'png-text' | 'sidecar' } = {}
): Promise<Setup> {
  const x = await chatHarness(name)
  h = x
  drawn = []
  const folder = join(x.dir, 'prints')
  const opened: string[] = []
  const shown: string[] = []
  const picks: (string | undefined)[] = []
  const svc = new PrintSaveService({
    db: x.db,
    dataDir: x.dataDir,
    roots: [x.dataDir],
    fileOf: (id) => x.images.fileOf(id),
    // The hidden window's stand-in: a picture of the size asked for (its first pixel see-through).
    svg: {
      frames: async (svg, width, height, times, dir) => {
        drawn.push({ svg, width, height, times })
        const p = join(dir, 'svg_0001.png')
        await writeFile(
          p,
          encodePng(width, height, (x, y) => [x & 255, y & 255, 9, x + y ? 255 : 0])
        )
        return [p]
      }
    },
    ffmpeg: async () =>
      o.ffmpeg === false ? null : { file: process.execPath, prefix: [FAKE_FFMPEG] },
    removeLocation: () => o.removeLocation ?? true,
    exportMeta: () => ({ metadata: o.metadata ?? 'none', fields: ['prompt', 'model'] }),
    pickFolder: async (def) => {
      picks.push(def)
      return folder
    },
    openPath: async (p) => {
      opened.push(p)
      return ''
    },
    showItem: (p) => shown.push(p),
    timeoutMs: 10_000
  })
  const save = (bytes: Uint8Array, n: string, print?: PrintSize, mime = 'image/png') =>
    x.images.save({
      bytes,
      mime,
      sessionId: null,
      messageId: null,
      n: 1,
      name: n,
      ...(print ? { print } : {})
    })
  return { h: x, svc, folder, opened, shown, picks, save }
}

const solid = (w: number, hgt: number) =>
  encodePng(w, hgt, (x, y) => [x & 255, y & 255, (x + y) & 255, 255])

describe('Save for print', () => {
  it('trims a few pixels evenly and writes the PPI (816 × 1120 → 815 × 1110 at 300)', async () => {
    const s = await setup('print-trim', { ffmpeg: false })
    const a = await s.save(solid(816, 1120), 'card 046', card)
    const [plan] = await s.svc.plan([a.id])
    expect(plan).toMatchObject({
      how: 'trim',
      to: { width: 815, height: 1110 },
      cut: { x: 1, y: 10 }
    })
    const f = await s.svc.chooseFolder([a.id])
    const r = await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    expect(r.saved).toHaveLength(1)
    expect(r.saved[0].name).toBe('card 046.png')
    const out = await readFile(join(s.folder, 'card 046.png'))
    const img = await pngPixels(out)
    expect([img.width, img.height]).toEqual([815, 1110])
    expect(pngPpi(out)).toEqual({ x: 300, y: 300 })
    // The centre: x from 0, y from 5 (1 and 10 px cut, split evenly).
    expect([...img.data.subarray(0, 4)]).toEqual([0, 5, 5, 255])
  })

  it('1.7.1: no transparency → written as RGB (smaller), every pixel the same; any → RGBA', async () => {
    const s = await setup('print-rgb', { ffmpeg: false })
    const opaque = await s.save(solid(816, 1120), 'opaque', card)
    // The same picture with one pixel a little transparent (in the part that's kept).
    const seeThrough = await s.save(
      encodePng(816, 1120, (x, y) => [
        x & 255,
        y & 255,
        (x + y) & 255,
        x === 400 && y === 500 ? 254 : 255
      ]),
      'see-through',
      card
    )
    const f = await s.svc.chooseFolder([opaque.id, seeThrough.id])
    await s.svc.save(f!.token, [opaque.id, seeThrough.id], { keepBoth: false, cropOk: false })
    const rgb = await readFile(join(s.folder, 'opaque.png'))
    const rgba = await readFile(join(s.folder, 'see-through.png'))
    expect(pngHeader(pngChunks(rgb)).colorType).toBe(2)
    expect(pngHeader(pngChunks(rgba)).colorType).toBe(6)
    expect(rgb.length).toBeLessThan(rgba.length)
    expect(pngPpi(rgb)).toEqual({ x: 300, y: 300 })
    // The same pixels as the RGBA one, apart from that one alpha value.
    const a = await pngPixels(rgb)
    const b = await pngPixels(rgba)
    expect([a.width, a.height]).toEqual([815, 1110])
    const at = ((500 - 5) * 815 + (400 - 0)) * 4 + 3
    expect(b.data[at]).toBe(254)
    b.data[at] = 255
    expect(Buffer.from(a.data).equals(Buffer.from(b.data))).toBe(true)
  })

  it('an image at exactly the size gets only the PPI: every other chunk and the pixels stay', async () => {
    const s = await setup('print-exact', { ffmpeg: false })
    const base = solid(815, 1110)
    const a = await s.save(base, 'exact', card)
    const f = await s.svc.chooseFolder([a.id])
    await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    const out = await readFile(join(s.folder, 'exact.png'))
    expect(pngPpi(out)).toEqual({ x: 300, y: 300 })
    const idat = (b: Uint8Array) =>
      pngChunks(b)
        .find((c) => c.type === 'IDAT')!
        .data.toString('hex')
    expect(idat(out)).toBe(idat(base))
  })

  it('a different size is scaled evenly with ffmpeg’s fixed arguments, then trimmed: never stretched', async () => {
    const s = await setup('print-resize')
    const a = await s.save(solid(400, 550), 'small', card)
    const [plan] = await s.svc.plan([a.id])
    // 815 wide covers: 550 × 815 / 400 = 1120.6 → 1121 tall; 11 px cut.
    expect(plan).toMatchObject({ how: 'resize', factor: 2.04, cut: { x: 0, y: 11 }, crop: false })
    const f = await s.svc.chooseFolder([a.id])
    const r = await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    expect(r.skipped).toEqual([])
    const img = await pngPixels(await readFile(join(s.folder, 'small.png')))
    expect([img.width, img.height]).toEqual([815, 1110])
    // The app's own temp folder is left empty.
    expect(await readdir(join(s.h.dataDir, 'convert-tmp')).catch(() => [])).toEqual([])
  })

  it('ffmpeg gets only fixed arguments and checked integers', () => {
    const args = printScaleArgs('C:\\t\\in', 'png_pipe', 815, 'C:\\t\\out.png')
    expect(args).toContain('scale=815:-1:flags=lanczos,format=rgba')
    expect(
      args.slice(args.indexOf('-protocol_whitelist'), args.indexOf('-protocol_whitelist') + 2)
    ).toEqual(['-protocol_whitelist', 'file,pipe'])
    for (const bad of [0, 15, 20_001, 1.5, NaN])
      expect(() => printScaleArgs('a', 'png_pipe', bad, 'b')).toThrow()
  })

  it('another shape needs your OK; without it nothing is written', async () => {
    const s = await setup('print-crop')
    const a = await s.save(solid(1000, 1000), 'square', card)
    const [plan] = await s.svc.plan([a.id])
    expect(plan.crop).toBe(true)
    const f = await s.svc.chooseFolder([a.id])
    const r = await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    expect(r.saved).toEqual([])
    expect(r.skipped[0].why).toMatch(/cut off/)
    expect(await readdir(s.folder)).toEqual([])
  })

  it('without ffmpeg only the trim case is offered', async () => {
    const s = await setup('print-noff', { ffmpeg: false })
    const a = await s.save(solid(400, 550), 'small', card)
    const [plan] = await s.svc.plan([a.id])
    expect(plan.problem).toMatch(/ffmpeg/)
  })

  it('never over a file: a taken name is skipped, or kept both with a suffix', async () => {
    const s = await setup('print-taken', { ffmpeg: false })
    const a = await s.save(solid(816, 1120), 'card', card)
    await mkdir(s.folder, { recursive: true })
    await writeFile(join(s.folder, 'card.png'), 'mine')
    const f = await s.svc.chooseFolder([a.id])
    expect(f!.taken).toEqual(['card.png'])
    const no = await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    expect(no.saved).toEqual([])
    expect(await readFile(join(s.folder, 'card.png'), 'utf8')).toBe('mine')
    const yes = await s.svc.save(f!.token, [a.id], { keepBoth: true, cropOk: false })
    expect(yes.saved[0].name).toBe('card (2).png')
    expect(await readFile(join(s.folder, 'card.png'), 'utf8')).toBe('mine')
  })

  it('names are made safe; an image without a print size uses the one you pick', async () => {
    const s = await setup('print-name', { ffmpeg: false })
    const a = await s.save(solid(816, 1120), 'a/b:c*?')
    expect((await s.svc.plan([a.id]))[0].problem).toMatch(/Pick a print size/)
    const f = await s.svc.chooseFolder([a.id])
    const r = await s.svc.save(f!.token, [a.id], { print: card, keepBoth: false, cropOk: false })
    expect(r.saved[0].name).toBe('a b c.png')
  })

  it('a PNG loses its text and EXIF chunks (never inflated); colour chunks stay', async () => {
    const s = await setup('print-location', { ffmpeg: false })
    const base = solid(815, 1110)
    const text = pngChunk('tEXt', Buffer.from('Comment\0hello', 'latin1'))
    const ztxt = pngChunk(
      'zTXt',
      Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0', 'latin1'), zlib.deflateSync('<x/>')])
    )
    const srgb = pngChunk('sRGB', Buffer.from([0]))
    const c = pngChunks(base)
    const withText = Buffer.concat([
      PNG_SIGNATURE,
      base.subarray(c[0].at, c[0].at + 12 + c[0].data.length),
      srgb,
      text,
      ztxt,
      ...c.slice(1).map((x) => base.subarray(x.at, x.at + 12 + x.data.length))
    ])
    const a = await s.save(withText, 'located', card)
    const f = await s.svc.chooseFolder([a.id])
    vi.mocked(zlib.inflateSync).mockClear()
    await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    expect(zlib.inflateSync).not.toHaveBeenCalled()
    const out = await readFile(join(s.folder, 'located.png'))
    expect(pngChunks(out).map((x) => x.type)).toEqual(['IHDR', 'sRGB', 'pHYs', 'IDAT', 'IEND'])
  })

  it('metadata is never written into the PNG: “In the PNG” writes none, a sidecar only when set', async () => {
    for (const metadata of ['png-text', 'sidecar'] as const) {
      const s = await setup(`print-meta-${metadata}`, { ffmpeg: false, metadata })
      const a = await s.save(solid(815, 1110), 'card', card)
      s.h.db.assets.put({ ...a, prompt: 'a secret prompt' })
      const f = await s.svc.chooseFolder([a.id])
      await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
      const out = await readFile(join(s.folder, 'card.png'))
      expect(pngChunks(out).map((x) => x.type)).toEqual(['IHDR', 'pHYs', 'IDAT', 'IEND'])
      expect(out.includes('a secret prompt')).toBe(false)
      const names = await readdir(s.folder)
      expect(names.some((n) => n.endsWith('.json'))).toBe(metadata === 'sidecar')
      await h!.close()
      h = undefined
    }
  })

  it('an image with a rotation flag is refused; the size comes from the file, never the records', async () => {
    const s = await setup('print-rotated', { ffmpeg: false })
    // EXIF orientation 6 in an eXIf chunk.
    const tiff = Buffer.from([
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01,
      0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
    ])
    const plain = solid(1110, 815)
    const rotated = Buffer.concat([
      PNG_SIGNATURE,
      plain.subarray(8, 33),
      pngChunk('eXIf', tiff),
      plain.subarray(33)
    ])
    const r = await s.save(rotated, 'rotated', card)
    expect((await s.svc.plan([r.id]))[0].problem).toBe(
      'This image has a rotation flag: rotate it first in Conversions'
    )
    // Records that say otherwise (an import without the facts) don't change the plan.
    const a = await s.save(solid(816, 1120), 'card', card)
    s.h.db.assets.put({ ...a, facts: { ...a.facts!, shownWidth: 1120, shownHeight: 816 } })
    expect((await s.svc.plan([a.id]))[0]).toMatchObject({
      from: { width: 816, height: 1120 },
      how: 'trim'
    })
  })

  it('keeps the same rectangle the print guides draw (a square image, a 6 × 4 in print)', async () => {
    const s = await setup('print-guides-same')
    const six: PrintSize = {
      id: 'p',
      name: '6×4',
      unit: 'in',
      width: 6_000,
      height: 4_000,
      ppi: 300
    }
    const a = await s.save(solid(1024, 1024), 'square', six)
    const [plan] = await s.svc.plan([a.id])
    expect(plan).toMatchObject({ how: 'resize', to: { width: 1800, height: 1200 } })
    // What the writer keeps: the scaled image's centre (cut split evenly, rounded down),
    // in the image's own pixels.
    const sw = plan.to.width + plan.cut!.x
    const sh = plan.to.height + plan.cut!.y
    const kept = [
      Math.floor(plan.cut!.x / 2) * (1024 / sw),
      Math.floor(plan.cut!.y / 2) * (1024 / sh),
      plan.to.width * (1024 / sw),
      plan.to.height * (1024 / sh)
    ]
    const doc =
      /data-guide="document" x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(
        guidesSvg(six, 1024, 1024)
      )!
    expect(doc.slice(1).map(Number)).toEqual(kept)
    // Inside the image (never wider than it).
    expect(kept[0]).toBe(0)
    expect(kept[2]).toBe(1024)
  })

  it('reads only the size and the EXIF: a compressed text chunk is never inflated', async () => {
    const s = await setup('print-ztxt', { ffmpeg: false })
    const plain = solid(815, 1110)
    const text = Buffer.concat([
      Buffer.from('Comment\0\0', 'latin1'),
      zlib.deflateSync(Buffer.alloc(1_000_000, 0x41))
    ])
    const withText = Buffer.concat([
      PNG_SIGNATURE,
      plain.subarray(8, 33),
      pngChunk('zTXt', text),
      plain.subarray(33)
    ])
    const a = await s.save(withText, 'with text', card)
    vi.mocked(zlib.inflateSync).mockClear()
    expect((await s.svc.plan([a.id]))[0]).toMatchObject({ how: 'exact' })
    expect(zlib.inflateSync).not.toHaveBeenCalled()
  })

  it('refuses animations, videos and prints over 40 MP', async () => {
    const s = await setup('print-refuse', { ffmpeg: false })
    const huge = await s.save(solid(816, 1120), 'huge', {
      ...card,
      ppi: 2400,
      width: 500_000,
      height: 500_000
    })
    expect((await s.svc.plan([huge.id]))[0].problem).toMatch(/40 million/)
  })

  it('planning reads only the header (a PNG’s chunks before its first IDAT), never the whole file', async () => {
    const s = await setup('print-head', { ffmpeg: false })
    const a = await s.save(solid(815, 1110), 'card', card)
    vi.mocked(fsp.readFile).mockClear()
    expect((await s.svc.plan([a.id]))[0]).toMatchObject({
      how: 'exact',
      from: { width: 815, height: 1110 }
    })
    expect(fsp.readFile).not.toHaveBeenCalled()
  })

  it('a WebP with its EXIF after the image data: the plan and the save agree (refused for its rotation)', async () => {
    const s = await setup('print-webp', { ffmpeg: false })
    const chunk = (fourcc: string, data: Buffer): Buffer => {
      const h = Buffer.alloc(8)
      h.write(fourcc, 0, 'latin1')
      h.writeUInt32LE(data.length, 4)
      return Buffer.concat([h, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0)])
    }
    const vp8x = Buffer.alloc(10)
    vp8x[0] = 0x08
    vp8x.writeUIntLE(814, 4, 3)
    vp8x.writeUIntLE(1109, 7, 3)
    // EXIF orientation 6, after 600 KB of image data.
    const tiff = Buffer.from([
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01,
      0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
    ])
    const body = Buffer.concat([
      chunk('VP8X', vp8x),
      chunk('VP8L', Buffer.concat([Buffer.from([0x2f]), Buffer.alloc(600_000)])),
      chunk('EXIF', tiff)
    ])
    const head = Buffer.alloc(12)
    head.write('RIFF', 0, 'latin1')
    head.writeUInt32LE(body.length + 4, 4)
    head.write('WEBP', 8, 'latin1')
    const a = await s.save(Buffer.concat([head, body]), 'late exif', card, 'image/webp')
    expect((await s.svc.plan([a.id]))[0].problem).toBe(
      'This image has a rotation flag: rotate it first in Conversions'
    )
  })

  it('a video is refused from its record at once, before anything of it is read whole', async () => {
    const s = await setup('print-video', { ffmpeg: false })
    const mp4 = Buffer.concat([
      Buffer.from([0, 0, 0, 0x18]),
      Buffer.from('ftypisom', 'latin1'),
      Buffer.alloc(2_000_000)
    ])
    const v = await s.save(mp4, 'clip', card, 'video/mp4')
    vi.mocked(fsp.readFile).mockClear()
    const [plan] = await s.svc.plan([v.id], card)
    expect(fsp.readFile).not.toHaveBeenCalled()
    expect(plan.problem).toBe('Save for print works on still images')
  })

  it('two images with the same name in one batch: asked Keep both, then both saved', async () => {
    const s = await setup('print-batch-names', { ffmpeg: false })
    const a = await s.save(solid(815, 1110), 'card', card)
    const b = await s.save(solid(815, 1110), 'card', card)
    const f = await s.svc.chooseFolder([a.id, b.id])
    expect(f!.taken).toEqual(['card.png'])
    const r = await s.svc.save(f!.token, [a.id, b.id], { keepBoth: true, cropOk: false })
    expect(r.saved.map((x) => x.name)).toHaveLength(2)
    expect((await readdir(s.folder)).filter((n) => n.endsWith('.png'))).toHaveLength(2)
  })

  it('a quit without Save for print keeps the remembered folders (never the defaults over them)', async () => {
    const s = await setup('print-folders-quit', { ffmpeg: false })
    const a = await s.save(solid(816, 1120), 'card', card)
    await s.svc.chooseFolder([a.id])
    await s.svc.close()
    const file = join(s.h.dataDir, 'print-folders.json')
    const stored = await readFile(file, 'utf8')
    expect(JSON.parse(stored)).toEqual({ folders: { _: s.folder } })
    // The next start: Save for print isn't used, the app quits.
    const next = (picks: (string | undefined)[]) =>
      new PrintSaveService({
        db: s.h.db,
        dataDir: s.h.dataDir,
        roots: [s.h.dataDir],
        fileOf: (id) => s.h.images.fileOf(id),
        ffmpeg: async () => null,
        removeLocation: () => true,
        exportMeta: () => ({ metadata: 'none', fields: [] }),
        pickFolder: async (def) => {
          picks.push(def)
          return s.folder
        },
        openPath: async () => '',
        showItem: () => undefined,
        timeoutMs: 10_000
      })
    await next([]).close()
    expect(await readFile(file, 'utf8')).toBe(stored)
    // And the start after that still starts in it.
    const picks: (string | undefined)[] = []
    await next(picks).chooseFolder([a.id])
    expect(picks).toEqual([s.folder])
  })

  it('remembers the folder per project, and opens or shows only files it just saved', async () => {
    const s = await setup('print-open', { ffmpeg: false })
    const a = await s.save(solid(816, 1120), 'card', card)
    const f = await s.svc.chooseFolder([a.id])
    await s.svc.chooseFolder([a.id])
    expect(s.picks).toEqual([undefined, s.folder])
    const r = await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    await s.svc.open(r.saved[0].token)
    await s.svc.show(r.saved[0].token)
    expect(s.opened).toEqual([join(s.folder, 'card.png')])
    expect(s.shown).toEqual([join(s.folder, 'card.png')])
    // Moved or deleted since: said, and nothing is opened or shown.
    const other = await s.svc.save(f!.token, [a.id], { keepBoth: true, cropOk: false })
    await unlink(join(s.folder, other.saved[0].name))
    await expect(s.svc.show(other.saved[0].token)).rejects.toThrow('The file isn’t there any more')
    await expect(s.svc.open(other.saved[0].token)).rejects.toThrow('The file isn’t there any more')
    expect(s.opened).toHaveLength(1)
    expect(s.shown).toHaveLength(1)
    // Only by token, for a file saved in this session; one you replaced yourself opens as it is now.
    await writeFile(join(s.folder, 'card.png'), solid(4, 4))
    await s.svc.open(r.saved[0].token)
    expect(s.opened).toEqual([join(s.folder, 'card.png'), join(s.folder, 'card.png')])
    await expect(s.svc.open('C:\\Windows\\notepad.exe')).rejects.toThrow()
    await expect(
      s.svc.save('not-a-token', [a.id], { keepBoth: false, cropOk: false })
    ).rejects.toThrow(/folder again/)
  })
})

describe('an SVG (1.14.0): drawn at the print’s own pixels, never enlarged', () => {
  const svg = (box: string, body = ''): Uint8Array =>
    new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${box}">${body}<circle r="1"/></svg>`
    )

  it('the print’s shape: drawn exactly at its pixels, cleaned, with the PPI; no ffmpeg', async () => {
    const s = await setup('print-svg', { ffmpeg: false })
    // 69 × 94 mm at 300 PPI is 815 × 1110; the drawing is the same shape, tiny and not whole.
    const a = await s.save(svg('8.15 11.1'), 'card', card, 'image/svg+xml')
    await writeFile(a.path, svg('8.15 11.1', '<script>alert(1)</script>'))
    const [plan] = await s.svc.plan([a.id])
    expect(plan).toMatchObject({ how: 'draw', to: { width: 815, height: 1110 }, crop: false })
    expect(plan.cut).toEqual({ x: 0, y: 0 })
    const f = await s.svc.chooseFolder([a.id])
    const r = await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    expect(r.saved.map((x) => x.name)).toEqual(['card.png'])
    expect(drawn).toEqual([
      { svg: expect.not.stringMatching(/script/), width: 815, height: 1110, times: [0] }
    ])
    const out = await readFile(join(s.folder, 'card.png'))
    const img = await pngPixels(out)
    expect([img.width, img.height]).toEqual([815, 1110])
    expect(pngPpi(out)).toEqual({ x: 300, y: 300 })
    // What was see-through stays so.
    expect(img.data[3]).toBe(0)
  })

  it('one with a size and no viewBox is drawn with one, so it fills the print; its file stays as it was', async () => {
    const s = await setup('print-svg-nobox', { ffmpeg: false })
    const file =
      '<svg xmlns="http://www.w3.org/2000/svg" width="163" height="222px"><rect width="163" height="222"/></svg>'
    const a = await s.save(new TextEncoder().encode(file), 'plain', card, 'image/svg+xml')
    const before = await readFile(a.path, 'utf8')
    const f = (await s.svc.chooseFolder([a.id]))!
    const r = await s.svc.save(f.token, [a.id], { keepBoth: false, cropOk: false })
    expect(r.skipped).toEqual([])
    expect(drawn).toHaveLength(1)
    expect(drawn[0].svg).toBe(file.replace('<svg', '<svg viewBox="0 0 163 222"'))
    expect(drawn[0].width).toBeGreaterThanOrEqual(815)
    expect(await readFile(a.path, 'utf8')).toBe(before)
  })

  it('one 2 by 3 inches with no viewBox fits a 2 × 3 inch print exactly: nothing cut', async () => {
    const s = await setup('print-svg-inches', { ffmpeg: false })
    const two = { ...card, name: '2 × 3 in', unit: 'in' as const, width: 2_000, height: 3_000 }
    const file =
      '<svg xmlns="http://www.w3.org/2000/svg" width="2in" height="3in"><rect width="192" height="288"/></svg>'
    const a = await s.save(new TextEncoder().encode(file), 'label', two, 'image/svg+xml')
    const [plan] = await s.svc.plan([a.id])
    expect(plan).toMatchObject({ to: { width: 600, height: 900 }, crop: false })
    expect(plan.cut).toEqual({ x: 0, y: 0 })
    const f = (await s.svc.chooseFolder([a.id]))!
    await s.svc.save(f.token, [a.id], { keepBoth: false, cropOk: false })
    expect(drawn).toEqual([
      {
        svg: file.replace('<svg', '<svg viewBox="0 0 192 288"'),
        width: 600,
        height: 900,
        times: [0]
      }
    ])
  })

  it('another shape: covers the print, asks before it cuts, then trims evenly', async () => {
    const s = await setup('print-svg-crop', { ffmpeg: false })
    const a = await s.save(svg('100 100'), 'square', card, 'image/svg+xml')
    const [plan] = await s.svc.plan([a.id])
    expect(plan).toMatchObject({ how: 'draw', crop: true, cut: { x: 297, y: 2 } })
    const f = await s.svc.chooseFolder([a.id])
    const no = await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    expect(no.skipped[0].why).toMatch(/cut off part/)
    expect(drawn).toHaveLength(0)
    await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: true })
    expect(drawn[0]).toMatchObject({ width: 1112, height: 1112 })
    const img = await pngPixels(await readFile(join(s.folder, 'square.png')))
    expect([img.width, img.height]).toEqual([815, 1110])
    // Its own edge pixel (see-through here) is trimmed off.
    expect(img.data[3]).toBe(255)
  })

  it('an animated SVG, a changed file and a print over the limits are refused', async () => {
    const s = await setup('print-svg-no', { ffmpeg: false })
    const moves = await s.save(
      svg('8.15 11.1', '<rect><animate attributeName="x" to="1" dur="1s"/></rect>'),
      'moves',
      card,
      'image/svg+xml'
    )
    const long = await s.save(svg('1 100'), 'long', card, 'image/svg+xml')
    // One saved before 1.14.0, its record saying nothing: read from its own code.
    const older = await s.save(
      svg('8.15 11.1', '<style>@keyframes a{to{opacity:0}}</style>'),
      'older',
      card,
      'image/svg+xml'
    )
    s.h.db.assets.put({ ...older, animated: undefined, durationMs: undefined })
    const [m, l, o] = await s.svc.plan([moves.id, long.id, older.id])
    expect(m.problem).toMatch(/still images \(this SVG is animated\)/)
    expect(o.problem).toBe(m.problem)
    expect(l.problem).toMatch(/too large to make/)
    const a = await s.save(svg('100 100'), 'a', card, 'image/svg+xml')
    const f = await s.svc.chooseFolder([a.id])
    const plan = s.svc.plan.bind(s.svc)
    vi.spyOn(s.svc, 'plan').mockImplementation(async (...args) => {
      const r = await plan(...args)
      await writeFile(a.path, svg('100 300'))
      return r
    })
    const r = await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: true })
    expect(r.skipped[0].why).toMatch(/Its file changed/)
    expect(drawn).toHaveLength(0)
  })
})
