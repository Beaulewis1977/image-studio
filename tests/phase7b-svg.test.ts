// Phase 7b: SVG → PNG / JPEG at any size, and an animated SVG → frames →
// GIF / WebP / MP4 / WebM. The hidden window is replaced by a fake renderer
// here (it writes small PNGs); what it's given is checked: only the cleaned
// SVG, at the size and times the recipe says.

import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkRecipe } from '../src/shared/recipe'
import { buildArgs } from '../src/main/media/recipe-args'
import { ConvertService, CONVERT_TMP, svgDirect } from '../src/main/media/convert'
import { FfmpegTool } from '../src/main/media/ffmpeg-tool'
import {
  frameTimes,
  stitch,
  svgFrameName,
  tilesFor,
  type SvgFrameRenderer
} from '../src/main/media/svg-tiles'
import { encodePng } from '../src/main/fixtures/png'
import { convertHarness, type ConvertHarness } from './convert-harness'

let c: ConvertHarness | undefined
afterEach(async () => {
  await c?.h.close()
  c = undefined
})

const ANIMATED =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" onload="alert(1)"><script>alert(1)</script><circle cx="20" cy="50" r="10"><animate attributeName="cx" from="20" to="180" dur="2s" repeatCount="indefinite"/></circle></svg>'

/** A fake hidden window: writes a small PNG per frame, and remembers what it was asked. */
function fakeRenderer() {
  const calls: { svg: string; width: number; height: number; times: number[]; bg?: string }[] = []
  const r: SvgFrameRenderer = {
    async frames(svg, width, height, times, dir, _signal, bg) {
      calls.push({ svg, width, height, times, ...(bg ? { bg } : {}) })
      const out: string[] = []
      for (const [i] of times.entries()) {
        const p = join(dir, svgFrameName(i + 1))
        await writeFile(
          p,
          encodePng(4, 2, () => [i * 10, 0, 0, 255]),
          { flag: 'wx' }
        )
        out.push(p)
      }
      return out
    },
    jpeg: () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xd9]),
    close: () => undefined
  }
  return { r, calls }
}

describe('tiles and frame times (pure)', () => {
  it('a picture larger than the screen is covered by tiles, in rows', () => {
    expect(tilesFor(100, 50, 2048, 2048)).toEqual([{ x: 0, y: 0, width: 100, height: 50 }])
    expect(tilesFor(5000, 3000, 2048, 2048)).toEqual([
      { x: 0, y: 0, width: 2048, height: 2048 },
      { x: 2048, y: 0, width: 2048, height: 2048 },
      { x: 4096, y: 0, width: 904, height: 2048 },
      { x: 0, y: 2048, width: 2048, height: 952 },
      { x: 2048, y: 2048, width: 2048, height: 952 },
      { x: 4096, y: 2048, width: 904, height: 952 }
    ])
  })

  it('stitched back in place (a wider capture is cut to its part)', () => {
    const px = (v: number, w: number, h: number) => new Uint8Array(w * h * 4).fill(v)
    const out = stitch(3, 2, [
      { tile: { x: 0, y: 0, width: 2, height: 2 }, pixels: px(1, 2, 2), stride: 8 },
      // Captured 2 wide for a 1-wide tile.
      { tile: { x: 2, y: 0, width: 1, height: 2 }, pixels: px(2, 2, 2), stride: 8 }
    ])
    expect(Array.from(out.filter((_, i) => i % 4 === 0))).toEqual([1, 1, 2, 1, 1, 2])
  })

  it('frame times: from 0, every 1000/fps ms, before the end', () => {
    expect(frameTimes(0, 24)).toEqual([0])
    expect(frameTimes(1000, 4)).toEqual([0, 250, 500, 750])
    expect(frameTimes(500, 3)).toEqual([0, 333])
  })
})

describe('the argument list for an SVG’s frames', () => {
  it('the app’s own numbered PNGs, at the rate they were drawn', () => {
    const r = checkRecipe({
      kind: 'svg',
      inputs: ['s'],
      svg: { width: 400, durationMs: 2000, fps: 12 },
      steps: [],
      output: { format: 'mp4', plays: 1 }
    })
    const b = buildArgs(r, {
      inputs: [
        {
          path: 'C:\\data\\convert-tmp\\job\\svg\\svg_%04d.png',
          demuxer: 'image2',
          width: 400,
          height: 200,
          moving: true,
          durationMs: 2000,
          fps: 12
        }
      ],
      outPath: 'C:\\data\\convert-tmp\\job\\out.mp4'
    })
    const i = b.args.indexOf('-i')
    expect(b.args.slice(i - 6, i + 2)).toEqual([
      '-protocol_whitelist',
      'file,pipe',
      '-framerate',
      '12',
      '-f',
      'image2',
      '-i',
      'C:\\data\\convert-tmp\\job\\svg\\svg_%04d.png'
    ])
    // No extra 30 fps: the frames are already at a fixed rate.
    expect(b.args[b.args.indexOf('-filter_complex') + 1]).toBe(
      '[0:v]scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[out]'
    )
    expect(b.plan).toMatchObject({ width: 400, height: 200, durationMs: 2000, frames: 24 })
  })
})

describe('SVG conversions (fake window, fake ffmpeg)', () => {
  it('one with a size and no viewBox is drawn with one at any size; its file stays as it was', async () => {
    c = await convertHarness('7b-svg-nobox')
    const plain =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100"/></svg>'
    const a = await c.save(new TextEncoder().encode(plain), 'image/svg+xml', 'a square')
    const before = await readFile(a.path, 'utf8')
    const { r, calls } = fakeRenderer()
    const convert = new ConvertService({
      dataDir: c.h.dataDir,
      db: c.h.db,
      images: c.h.images,
      ffmpeg: new FfmpegTool({ dataDir: c.h.dataDir, allowDownload: () => () => undefined }),
      svg: r
    })
    const job = await convert.convert({
      kind: 'svg',
      inputs: [a.id],
      svg: { width: 1000 },
      steps: [],
      output: { format: 'png', plays: 1 }
    })
    expect(job.state).toBe('done')
    expect(calls.map((x) => [x.svg, x.width, x.height])).toEqual([
      [plain.replace('<svg', '<svg viewBox="0 0 100 100"'), 1000, 1000]
    ])
    expect(await readFile(a.path, 'utf8')).toBe(before)
  })

  it('keeps the SVG’s own shape: in inches with no viewBox, and one not in whole pixels', async () => {
    c = await convertHarness('7b-svg-shape')
    const { r, calls } = fakeRenderer()
    const convert = new ConvertService({
      dataDir: c.h.dataDir,
      db: c.h.db,
      images: c.h.images,
      ffmpeg: new FfmpegTool({ dataDir: c.h.dataDir, allowDownload: () => () => undefined }),
      svg: r
    })
    for (const tag of ['width="2in" height="3in"', 'viewBox="0 0 2.5 3.5"']) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" ${tag}><rect width="9" height="9"/></svg>`
      const a = await c.save(new TextEncoder().encode(svg), 'image/svg+xml', 'shape')
      // One saved before its size was read: nothing on its record.
      c.h.db.assets.put({ ...c.h.db.assets.get(a.id)!, width: undefined, height: undefined })
      const job = await convert.convert({
        kind: 'svg',
        inputs: [a.id],
        svg: { width: 1000 },
        steps: [],
        output: { format: 'png', plays: 1 }
      })
      expect(job.state).toBe('done')
    }
    expect(calls.map((x) => [x.width, x.height])).toEqual([
      [1000, 1500],
      [1000, 1400]
    ])
    expect(calls[0].svg).toMatch(/^<svg viewBox="0 0 192 288"/)
  })

  it('is planned at its own shape, whatever its record says: the megapixel limit too', async () => {
    c = await convertHarness('7b-svg-plan')
    const { r, calls } = fakeRenderer()
    const convert = new ConvertService({
      dataDir: c.h.dataDir,
      db: c.h.db,
      images: c.h.images,
      ffmpeg: new FfmpegTool({ dataDir: c.h.dataDir, allowDownload: () => () => undefined }),
      svg: r
    })
    // Saved before its size was read: nothing on its record.
    const older = async (tag: string): Promise<string> => {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" ${tag}><rect width="9" height="9"/></svg>`
      const a = await c!.save(new TextEncoder().encode(svg), 'image/svg+xml', 'older')
      c!.h.db.assets.put({ ...c!.h.db.assets.get(a.id)!, width: undefined, height: undefined })
      return a.id
    }
    const recipe = (id: string, width: number) => ({
      kind: 'svg',
      inputs: [id],
      svg: { width },
      steps: [],
      output: { format: 'png', plays: 1 }
    })
    // 7,500 × 5,000 is 37.5 megapixels: allowed (a square would be 56).
    const wide = await older('width="3in" height="2in"')
    expect(await convert.soundNote(recipe(wide, 7500))).toBeNull()
    expect((await convert.preview(recipe(wide, 7500), 'p1')).bytes.byteLength).toBeGreaterThan(0)
    expect((await convert.convert(recipe(wide, 7500))).state).toBe('done')
    expect(calls.map((x) => [x.width, x.height])).toEqual([
      [320, 213],
      [7500, 5000]
    ])
    // 5,500 × 8,250 is 45: refused before it starts (a square would be 30).
    const tall = await older('width="2in" height="3in"')
    await expect(convert.start(recipe(tall, 5500))).rejects.toThrow(/too large to draw/)
    // Its exact shape, not a rounded one (3 × 4), nor one side under a pixel.
    const card = await older('viewBox="0 0 2.5 3.5"')
    await expect(convert.start(recipe(card, 5400))).rejects.toThrow(/too large to draw/)
    const small = await older('viewBox="0 0 0.5 0.25"')
    expect((await convert.convert(recipe(small, 8000))).state).toBe('done')
    expect(calls.at(-1)).toMatchObject({ width: 8000, height: 4000 })
    // The panel's estimate and checks use the same size.
    expect(await convert.prepareAssets([wide, tall])).toMatchObject([
      { id: wide, width: 288, height: 192 },
      { id: tall, width: 192, height: 288 }
    ])
  })

  it('SVG → PNG at any size: no ffmpeg needed; drawn from the cleaned SVG', async () => {
    c = await convertHarness('7b-svg-png')
    const svg = await c.save(new TextEncoder().encode(ANIMATED), 'image/svg+xml', 'a dot')
    expect(svg).toMatchObject({ width: 200, height: 100 })
    const { r, calls } = fakeRenderer()
    // No ffmpeg set up at all.
    const convert = new ConvertService({
      dataDir: c.h.dataDir,
      db: c.h.db,
      images: c.h.images,
      ffmpeg: new FfmpegTool({ dataDir: c.h.dataDir, allowDownload: () => () => undefined }),
      svg: r
    })
    const recipe = {
      kind: 'svg',
      inputs: [svg.id],
      svg: { width: 3000 },
      steps: [],
      output: { format: 'png', plays: 1 }
    }
    expect(svgDirect(checkRecipe(recipe))).toBe(true)
    const job = await convert.convert(recipe)
    expect(job.state).toBe('done')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ width: 3000, height: 1500, times: [0] })
    expect(calls[0].svg).not.toMatch(/script|onload|alert/)
    expect(calls[0].svg).toContain('<animate')
    expect(c.h.db.assets.get(job.assetId!)).toMatchObject({
      format: 'png',
      name: 'a dot (PNG)',
      lineage: { kind: 'convert', parentId: svg.id }
    })
    // JPEG: on white, no ffmpeg either.
    const jpg = await convert.convert({ ...recipe, output: { format: 'jpeg', plays: 1 } })
    expect(jpg.state).toBe('done')
    expect(calls[1].bg).toBe('#ffffff')
    // Anything more needs ffmpeg.
    await expect(
      convert.start({ ...recipe, output: { format: 'webp-still', plays: 1 } })
    ).rejects.toThrow(/Set up ffmpeg first/)
    expect(await readdir(join(c.h.dataDir, CONVERT_TMP))).toEqual([])
  })

  it('an animated SVG → GIF and MP4: its frames at the times asked, then ffmpeg', async () => {
    c = await convertHarness('7b-svg-anim')
    const svg = await c.save(new TextEncoder().encode(ANIMATED), 'image/svg+xml', 'a dot')
    const { r, calls } = fakeRenderer()
    const convert = new ConvertService({
      dataDir: c.h.dataDir,
      db: c.h.db,
      images: c.h.images,
      ffmpeg: c.ffmpeg,
      svg: r
    })
    const gif = await convert.convert({
      kind: 'svg',
      inputs: [svg.id],
      svg: { width: 300, durationMs: 1000, fps: 5 },
      steps: [{ op: 'crop', aspect: '1:1' }],
      output: { format: 'gif', plays: 0 }
    })
    expect(gif.state).toBe('done')
    expect(calls[0]).toMatchObject({ width: 300, height: 150, times: [0, 200, 400, 600, 800] })
    expect(calls[0].bg).toBeUndefined()
    const mp4 = await convert.convert({
      kind: 'svg',
      inputs: [svg.id],
      svg: { width: 300, durationMs: 400, fps: 10 },
      steps: [],
      output: { format: 'mp4', plays: 1 }
    })
    expect(mp4.state).toBe('done')
    expect(calls[1].bg).toBe('#ffffff')
    expect(c.h.db.assets.get(mp4.assetId!)).toMatchObject({ media: 'video', durationMs: 400 })
    expect(await readdir(join(c.h.dataDir, CONVERT_TMP))).toEqual([])
  })

  it('refused: not an SVG, too large, no window', async () => {
    c = await convertHarness('7b-svg-refused')
    const svg = await c.save(new TextEncoder().encode(ANIMATED), 'image/svg+xml', 'a dot')
    const { r } = fakeRenderer()
    const convert = new ConvertService({
      dataDir: c.h.dataDir,
      db: c.h.db,
      images: c.h.images,
      ffmpeg: c.ffmpeg,
      svg: r
    })
    const base = {
      kind: 'svg',
      svg: { width: 1000 },
      steps: [],
      output: { format: 'png', plays: 1 }
    }
    await expect(convert.start({ ...base, inputs: [c.still1.id] })).rejects.toThrow(/Pick an SVG/)
    // 8192 × 8192 is over 40 megapixels.
    const square = await c.save(
      new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>'),
      'image/svg+xml',
      'square'
    )
    await expect(
      convert.start({ ...base, inputs: [square.id], svg: { width: 8192 } })
    ).rejects.toThrow(/too large to draw/)
    await expect(c.convert.start({ ...base, inputs: [svg.id] })).rejects.toThrow(/isn’t available/)
  })
})

describe('the frames’ budget with the SVG’s real size (review 4 of PR #20)', () => {
  it('a record with stale dimensions: refused before anything is drawn', async () => {
    c = await convertHarness('7b-svg-stale-size')
    // Really 4 times taller than wide…
    const tall = await c.save(
      new TextEncoder().encode(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 400"><circle r="5"><animate attributeName="r" values="5;9;5" dur="1s" repeatCount="indefinite"/></circle></svg>'
      ),
      'image/svg+xml',
      'a tall one'
    )
    // …but its record says square (as an older or edited record could).
    c.h.db.assets.put({ ...tall, width: 100, height: 100 })
    const { r, calls } = fakeRenderer()
    const convert = new ConvertService({
      dataDir: c.h.dataDir,
      db: c.h.db,
      images: c.h.images,
      ffmpeg: c.ffmpeg,
      svg: r
    })
    // 200 frames at 1024 wide: about 210 million pixels if square (allowed), 840 million as it is.
    await expect(
      convert.start({
        kind: 'svg',
        inputs: [tall.id],
        svg: { width: 1024, durationMs: 10_000, fps: 20 },
        steps: [],
        output: { format: 'webm-vp9', plays: 1 }
      })
    ).rejects.toThrow(/1024 × 4096 is too much to draw/)
    expect(calls).toHaveLength(0)
    expect(convert.list()).toEqual([])
  })
})
