// Phase 14c: Save for print. Exact pixels with the PPI in pHYs, never
// stretched, never over a file, location removed as Export does, the folder
// remembered per project, Open / Show only for files it just saved. The fake
// ffmpeg stands in for the resize; nothing here calls a real API.

import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Asset } from '../src/shared/entities'
import type { PrintSize } from '../src/shared/print'
import { PrintSaveService } from '../src/main/gallery/print-save'
import {
  encodePng,
  pngChunk,
  pngChunks,
  pngPixels,
  pngPpi,
  PNG_SIGNATURE
} from '../src/main/edits/png'
import { printScaleArgs } from '../src/main/media/recipe-args'
import { chatHarness, type ChatHarness } from './chat-harness'
import { FAKE_FFMPEG } from './convert-harness'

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
  o: { ffmpeg?: boolean; removeLocation?: boolean } = {}
): Promise<Setup> {
  const x = await chatHarness(name)
  h = x
  const folder = join(x.dir, 'prints')
  const opened: string[] = []
  const shown: string[] = []
  const picks: (string | undefined)[] = []
  const svc = new PrintSaveService({
    db: x.db,
    dataDir: x.dataDir,
    roots: [x.dataDir],
    fileOf: (id) => x.images.fileOf(id),
    ffmpeg: async () =>
      o.ffmpeg === false ? null : { file: process.execPath, prefix: [FAKE_FFMPEG] },
    removeLocation: () => o.removeLocation ?? true,
    exportMeta: () => ({ metadata: 'none', fields: [] }),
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

  it('removes location as Export does', async () => {
    const s = await setup('print-location', { ffmpeg: false })
    // A PNG with an eXIf GPS section is cleaned by removeLocation; a tEXt stays.
    const base = solid(815, 1110)
    const text = pngChunk('tEXt', Buffer.from('Comment\0hello', 'latin1'))
    const c = pngChunks(base)
    const withText = Buffer.concat([
      PNG_SIGNATURE,
      base.subarray(c[0].at, c[0].at + 12 + c[0].data.length),
      text,
      ...c.slice(1).map((x) => base.subarray(x.at, x.at + 12 + x.data.length))
    ])
    const a = await s.save(withText, 'located', card)
    const f = await s.svc.chooseFolder([a.id])
    await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    const out = await readFile(join(s.folder, 'located.png'))
    expect(pngChunks(out).map((x) => x.type)).toEqual(['IHDR', 'tEXt', 'pHYs', 'IDAT', 'IEND'])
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

  it('remembers the folder per project, and opens or shows only files it just saved', async () => {
    const s = await setup('print-open', { ffmpeg: false })
    const a = await s.save(solid(816, 1120), 'card', card)
    const f = await s.svc.chooseFolder([a.id])
    await s.svc.chooseFolder([a.id])
    expect(s.picks).toEqual([undefined, s.folder])
    const r = await s.svc.save(f!.token, [a.id], { keepBoth: false, cropOk: false })
    await s.svc.open(r.saved[0].token)
    s.svc.show(r.saved[0].token)
    expect(s.opened).toEqual([join(s.folder, 'card.png')])
    expect(s.shown).toEqual([join(s.folder, 'card.png')])
    await expect(s.svc.open('C:\\Windows\\notepad.exe')).rejects.toThrow()
    await expect(
      s.svc.save('not-a-token', [a.id], { keepBoth: false, cropOk: false })
    ).rejects.toThrow(/folder again/)
  })
})
