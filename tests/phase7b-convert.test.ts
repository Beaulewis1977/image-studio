// Phase 7b: the toolkit through the service with the fake ffmpeg: stills
// from stills and from frames, extracted frames (several new images), and
// "fit under N MB" (a few tries, then nothing kept if it never fits). Every
// result is a NEW image; the originals never change; nothing is left in
// convert-tmp.

import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ConvertService, CONVERT_TMP, FIT_TRIES } from '../src/main/media/convert'
import { sampleGif } from '../src/main/fixtures/gif'
import { convertHarness, type ConvertHarness } from './convert-harness'

let c: ConvertHarness | undefined
afterEach(async () => {
  await c?.h.close()
  c = undefined
})

const sha = async (p: string) =>
  createHash('sha256')
    .update(await readFile(p))
    .digest('hex')

describe('the toolkit (fake ffmpeg)', () => {
  it('a still → crop, rotate, JPEG: a new image; the original untouched', async () => {
    c = await convertHarness('7b-still')
    const before = await sha(c.still1.path)
    const job = await c.convert.convert({
      inputs: [c.still1.id],
      steps: [
        { op: 'crop', aspect: '1:1' },
        { op: 'rotate', deg: 90 }
      ],
      output: { format: 'jpeg', plays: 1 }
    })
    expect(job).toMatchObject({ state: 'done', label: 'JPEG' })
    const a = c.h.db.assets.get(job.assetId!)!
    expect(a).toMatchObject({
      format: 'jpg',
      mime: 'image/jpeg',
      parentId: c.still1.id,
      lineage: { kind: 'convert', parentId: c.still1.id, inputIds: [c.still1.id] },
      name: 'red frame (JPEG)'
    })
    expect(a.animated).toBeFalsy()
    expect(await sha(c.still1.path)).toBe(before)
    expect(await readdir(join(c.h.dataDir, CONVERT_TMP))).toEqual([])
  })

  it('a still can’t be given timing, or made into an animation', async () => {
    c = await convertHarness('7b-still-refused')
    await expect(
      c.convert.start({
        inputs: [c.still1.id],
        steps: [{ op: 'trim', startMs: 0, endMs: 100 }],
        output: { format: 'png', plays: 1 }
      })
    ).rejects.toThrow(/doesn’t move, so “trim”/)
    await expect(
      c.convert.start({ inputs: [c.still1.id], steps: [], output: { format: 'apng', plays: 0 } })
    ).rejects.toThrow(/doesn’t move/)
  })

  it('APNG and AVIF from an animation', async () => {
    c = await convertHarness('7b-apng')
    const a = await c.convert.convert({
      inputs: [c.gif.id],
      steps: [],
      output: { format: 'apng', plays: 0 }
    })
    expect(c.h.db.assets.get(a.assetId!)).toMatchObject({
      format: 'png',
      name: 'a kite looping (APNG)'
    })
    const b = await c.convert.convert({
      inputs: [c.gif.id],
      steps: [],
      output: { format: 'avif', plays: 1, pick: { mode: 'at', atMs: 400 } }
    })
    expect(c.h.db.assets.get(b.assetId!)).toMatchObject({ format: 'avif', mime: 'image/avif' })
  })

  it('extract frames: several new images, in order, numbered', async () => {
    c = await convertHarness('7b-frames')
    const count = c.h.db.assets.list().length
    const job = await c.convert.convert({
      inputs: [c.gif.id],
      steps: [],
      output: { format: 'png', plays: 1, pick: { mode: 'frames', count: 4 } }
    })
    expect(job.state).toBe('done')
    expect(job.assetIds).toHaveLength(4)
    expect(job.assetId).toBe(job.assetIds![0])
    expect(job.assetIds!.map((id) => c!.h.db.assets.get(id)!.name)).toEqual([
      'a kite looping (PNG 1)',
      'a kite looping (PNG 2)',
      'a kite looping (PNG 3)',
      'a kite looping (PNG 4)'
    ])
    expect(c.h.db.assets.list()).toHaveLength(count + 4)
    expect(await readdir(join(c.h.dataDir, CONVERT_TMP))).toEqual([])
  })

  it('fit under N MB: fewer colours each try, and the recipe that fitted is kept', async () => {
    // The fake makes about 4 MB with 256 colours, 2 MB with 128.
    c = await convertHarness('7b-fit', { FAKE_FFMPEG_PAD: String(4 * 1024 * 1024) })
    const job = await c.convert.convert({
      inputs: [c.gif.id],
      steps: [],
      output: { format: 'gif', plays: 0, maxMb: 2.5 }
    })
    expect(job.state).toBe('done')
    const a = c.h.db.assets.get(job.assetId!)!
    expect(a.bytes).toBeLessThanOrEqual(2.5 * 1024 * 1024)
    expect(a.options).toMatchObject({ convert: { output: { colors: 128, maxMb: 2.5 } } })
  })

  it('fit under N MB that never fits: said, nothing kept', async () => {
    c = await convertHarness('7b-fit-fail', { FAKE_FFMPEG_PAD: String(40 * 1024 * 1024) })
    const count = c.h.db.assets.list().length
    const job = await c.convert.convert({
      inputs: [c.gif.id],
      steps: [],
      output: { format: 'gif', plays: 0, maxMb: 1 }
    })
    expect(FIT_TRIES).toBe(3)
    expect(job).toMatchObject({ state: 'failed' })
    expect(job.error).toMatch(/didn’t fit under 1 MB.*nothing was kept/)
    expect(c.h.db.assets.list()).toHaveLength(count)
    expect(await readdir(join(c.h.dataDir, CONVERT_TMP))).toEqual([])
  })
})

describe('AVIF sizes', () => {
  it('are read from its ispe box', async () => {
    const { imageSize } = await import('../src/main/chat/image-store')
    const ftyp = Buffer.from('0000001c667479706176696600000000617669666d6966316d696166', 'hex')
    const ispe = Buffer.alloc(20)
    ispe.writeUInt32BE(20, 0)
    ispe.write('ispe', 4, 'ascii')
    ispe.writeUInt32BE(640, 12)
    ispe.writeUInt32BE(360, 16)
    expect(imageSize(new Uint8Array(Buffer.concat([ftyp, Buffer.alloc(12), ispe])))).toEqual({
      width: 640,
      height: 360
    })
  })
})

describe('overlays and combining (fake ffmpeg)', () => {
  it('a caption: drawn by the app for the frame it goes on, laid over it; the text never reaches ffmpeg', async () => {
    c = await convertHarness('7b-caption')
    const text = '50% off: %{pts} "now" 🎉'
    const job = await c.convert.convert({
      inputs: [c.gif.id],
      steps: [
        { op: 'scale', width: 24 },
        { op: 'caption', text, font: 'segoe-bold', sizePct: 10, position: 'top-left', box: true }
      ],
      output: { format: 'gif', plays: 0 }
    })
    expect(job).toMatchObject({ state: 'done' })
    // Drawn once, at the frame's size (after the scale step), inside its margin.
    expect(c.captions.jobs).toEqual([
      {
        text,
        family: 'Segoe UI',
        weight: 700,
        color: '#ffffff',
        align: 'left',
        box: true,
        sizePx: 8,
        frameWidth: 24,
        frameHeight: 24,
        margin: 2
      }
    ])
    expect(await readdir(join(c.h.dataDir, CONVERT_TMP))).toEqual([])
    // Without the drawing window: said, nothing kept.
    const convert = new ConvertService({
      dataDir: c.h.dataDir,
      db: c.h.db,
      images: c.h.images,
      ffmpeg: c.ffmpeg,
      timeoutMs: 10_000
    })
    const count = c.h.db.assets.list().length
    const none = await convert.convert({
      inputs: [c.gif.id],
      steps: [{ op: 'caption', text: 'hi' }],
      output: { format: 'gif', plays: 0 }
    })
    expect(none).toMatchObject({ state: 'failed', error: 'Captions can’t be drawn right now.' })
    expect(c.h.db.assets.list()).toHaveLength(count)
  })

  it('a watermark: a still of the app’s own, in the lineage', async () => {
    c = await convertHarness('7b-watermark')
    const job = await c.convert.convert({
      inputs: [c.gif.id],
      steps: [{ op: 'watermark', assetId: c.still2.id, opacity: 0.8 }],
      output: { format: 'webp', plays: 0 }
    })
    expect(job.state).toBe('done')
    expect(c.h.db.assets.get(job.assetId!)!.lineage).toEqual({
      kind: 'convert',
      parentId: c.gif.id,
      inputIds: [c.gif.id, c.still2.id]
    })
    await expect(
      c.convert.start({
        inputs: [c.still1.id],
        steps: [{ op: 'watermark', assetId: c.gif.id }],
        output: { format: 'png', plays: 1 }
      })
    ).rejects.toThrow(/must be a still/)
    await expect(
      c.convert.start({
        inputs: [c.still1.id],
        steps: [{ op: 'watermark', assetId: 'gone-1' }],
        output: { format: 'png', plays: 1 }
      })
    ).rejects.toThrow(/isn’t there any more/)
  })

  it('join, side by side and a slideshow', async () => {
    c = await convertHarness('7b-combine')
    const gif2 = await c.save(sampleGif('two', 5, 100), 'image/gif', 'second clip')
    const join2 = await c.convert.convert({
      kind: 'join',
      inputs: [c.gif.id, gif2.id],
      steps: [],
      output: { format: 'mp4', plays: 1 }
    })
    expect(c.h.db.assets.get(join2.assetId!)).toMatchObject({
      media: 'video',
      lineage: { kind: 'convert', inputIds: [c.gif.id, gif2.id] }
    })
    const grid = await c.convert.convert({
      kind: 'stack',
      layout: 'grid',
      inputs: [c.still1.id, c.still2.id, c.still1.id],
      steps: [],
      output: { format: 'png', plays: 1 }
    })
    expect(grid.state).toBe('done')
    const slides = await c.convert.convert({
      inputs: [c.still1.id, c.still2.id],
      frameMs: 1000,
      crossfadeMs: 300,
      steps: [],
      output: { format: 'webm-vp9', plays: 1 }
    })
    expect(slides.state).toBe('done')
    await expect(
      c.convert.start({
        kind: 'join',
        inputs: [c.gif.id, c.still1.id],
        steps: [],
        output: { format: 'gif', plays: 0 }
      })
    ).rejects.toThrow(/animations or videos only/)
    await expect(
      c.convert.start({
        kind: 'stack',
        inputs: [c.gif.id, c.still1.id],
        steps: [],
        output: { format: 'gif', plays: 0 }
      })
    ).rejects.toThrow(/not both/)
  })
})
