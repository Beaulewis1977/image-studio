// Phase 7: conversions. A recipe is checked against an allow-list and built
// into a fixed argument list (never a command line from anyone); ffmpeg (the
// fake, tools/fake-ffmpeg, which refuses unsafe argument lists) writes into
// the app's own working folder; the result is saved as a NEW image through
// the never-overwrite path, lineage "convert"; failures, Cancel and crashes
// leave nothing in the library. Fake servers and the fake ffmpeg only.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkRecipe, RecipeError } from '../src/shared/recipe'
import { buildArgs, looksLike } from '../src/main/media/recipe-args'
import { assertSafeArgs, MAX_ARGS, MAX_COMMAND_LINE } from '../src/main/media/ffmpeg-run'
import { ConvertService, CONVERT_TMP } from '../src/main/media/convert'
import { FfmpegTool } from '../src/main/media/ffmpeg-tool'
import type { Asset } from '../src/shared/entities'
import { DEFAULT_ANIMATION, recipeOf } from '../src/shared/recipe'
import { sampleGif } from '../src/main/fixtures/gif'
import { encodePng } from '../src/main/fixtures/png'
import { chatHarness, type ChatHarness } from './chat-harness'

const FAKE = join(process.cwd(), 'tools', 'fake-ffmpeg', 'ffmpeg.mjs')

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

describe('recipes are checked', () => {
  const ok = { inputs: ['a-1'], steps: [], output: { format: 'gif', plays: 0 } }
  it('only known operations and formats, values in range', () => {
    expect(checkRecipe(ok)).toEqual({
      inputs: ['a-1'],
      steps: [],
      output: { format: 'gif', plays: 0 }
    })
    const bad: unknown[] = [
      null,
      { ...ok, inputs: [] },
      { ...ok, inputs: ['../x'] },
      { ...ok, output: { format: 'exe' } },
      { ...ok, steps: [{ op: 'shell', cmd: 'del *' }] },
      { ...ok, steps: [{ op: 'fps', fps: 1000 }] },
      { ...ok, steps: [{ op: 'scale', width: 'iw*2' }] },
      { ...ok, steps: [{ op: 'trim', startMs: 500, endMs: 100 }] },
      {
        ...ok,
        steps: [
          { op: 'fps', fps: 10 },
          { op: 'fps', fps: 12 }
        ]
      },
      { ...ok, output: { format: 'mp4', plays: 50 } },
      { ...ok, inputs: Array.from({ length: 61 }, (_, i) => `f-${i}`) },
      { ...ok, inputs: ['a', 'b'], steps: [{ op: 'trim', startMs: 0, endMs: 10 }] }
    ]
    for (const b of bad) expect(() => checkRecipe(b), JSON.stringify(b)).toThrow(RecipeError)
  })

  it('frames must each last at least one frame of the output (second review of PR #14)', () => {
    const frames = (frameMs: number, format: string, fps?: number) => ({
      inputs: ['a', 'b', 'c'],
      frameMs,
      steps: fps ? [{ op: 'fps', fps }] : [],
      output: { format, plays: format === 'gif' || format === 'webp' ? 0 : 1 }
    })
    expect(() => checkRecipe(frames(20, 'gif', 10))).toThrow(/at least 100 ms/)
    expect(() => checkRecipe(frames(99, 'webp', 10))).toThrow(/at least 100 ms/)
    expect(() => checkRecipe(frames(100, 'gif', 10))).not.toThrow()
    // Videos are made at 30 fps unless a rate is picked.
    expect(() => checkRecipe(frames(20, 'mp4'))).toThrow(/At 30 frames per second.*at least 34 ms/)
    expect(() => checkRecipe(frames(34, 'mp4'))).not.toThrow()
    expect(() => checkRecipe(frames(20, 'mp4', 50))).not.toThrow()
    // Without a rate, GIF and WebP use the frame length itself.
    expect(() => checkRecipe(frames(20, 'gif'))).not.toThrow()
    // GIF can't show more than 50 frames a second.
    expect(() =>
      checkRecipe({
        inputs: ['a'],
        steps: [{ op: 'fps', fps: 60 }],
        output: { format: 'gif', plays: 0 }
      })
    ).toThrow(/more than 50 frames per second/)
  })

  it('anything else in it is dropped (there is no way to pass ffmpeg arguments)', () => {
    const r = checkRecipe({
      ...ok,
      args: ['-i', 'http://evil'],
      output: { format: 'webp', plays: 2, x: 1 }
    })
    expect(r).toEqual({
      inputs: ['a-1'],
      steps: [],
      output: { format: 'webp', plays: 2, quality: 80, lossless: false }
    })
  })

  it('the window’s options make the same recipe', () => {
    expect(
      recipeOf(
        ['a'],
        { ...DEFAULT_ANIMATION, format: 'gif', fps: 12, width: 512, plays: 3 },
        {
          startMs: 100,
          endMs: 900
        }
      )
    ).toEqual({
      inputs: ['a'],
      steps: [
        { op: 'trim', startMs: 100, endMs: 900 },
        { op: 'fps', fps: 12 },
        { op: 'scale', width: 512 }
      ],
      output: { format: 'gif', plays: 3 }
    })
    expect(recipeOf(['a', 'b'], { ...DEFAULT_ANIMATION, format: 'mp4', repeat: 2 })).toEqual({
      inputs: ['a', 'b'],
      frameMs: 200,
      steps: [],
      output: { format: 'mp4', plays: 2 }
    })
  })
})

describe('the argument list', () => {
  const one = { path: 'C:\\lib\\kite.gif', width: 1024, height: 1024, durationMs: 1800 }
  it('GIF: fixed arguments, the path only after -i, never in the filter graph', () => {
    const r = checkRecipe({
      inputs: ['a'],
      steps: [
        { op: 'trim', startMs: 200, endMs: 1400 },
        { op: 'fps', fps: 12 },
        { op: 'scale', width: 512 }
      ],
      output: { format: 'gif', plays: 1 }
    })
    const b = buildArgs(r, { inputs: [one], outPath: 'C:\\data\\convert-tmp\\j\\out.gif' })
    expect(b.args).toEqual([
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostats',
      '-progress',
      'pipe:1',
      '-protocol_whitelist',
      'file,pipe',
      '-i',
      'C:\\lib\\kite.gif',
      '-filter_complex',
      '[0:v]trim=start=0.200:end=1.400,setpts=PTS-STARTPTS,fps=12,scale=512:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3[out]',
      '-map',
      '[out]',
      '-loop',
      '-1',
      '-n',
      'C:\\data\\convert-tmp\\j\\out.gif'
    ])
    expect(b.expectedMs).toBe(1200)
  })

  it('MP4: Windows’ H.264 encoder, even sizes, yuv420p, the clip repeated', () => {
    const r = checkRecipe({ inputs: ['a'], steps: [], output: { format: 'mp4', plays: 3 } })
    const b = buildArgs(r, { inputs: [one], outPath: 'C:\\o\\out.mp4' })
    const graph = b.args[b.args.indexOf('-filter_complex') + 1]
    expect(graph).toBe(
      '[0:v]fps=30,loop=loop=2:size=32767:start=0,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p[out]'
    )
    expect(b.args).toEqual(
      expect.arrayContaining(['-c:v', 'h264_mf', '-movflags', '+faststart', '-an'])
    )
    expect(b.expectedMs).toBe(5400)
    expect(b.args).not.toContain('libx264')
  })

  it('WebM: VP9, and AV1 with whichever encoder the build has', () => {
    const vp9 = buildArgs(
      checkRecipe({ inputs: ['a'], steps: [], output: { format: 'webm-vp9', plays: 1 } }),
      {
        inputs: [one],
        outPath: 'C:\\o\\out.webm'
      }
    )
    expect(vp9.args).toEqual(expect.arrayContaining(['-c:v', 'libvpx-vp9', '-crf', '32']))
    const av1 = (enc?: 'libsvtav1' | 'libaom-av1') =>
      buildArgs(
        checkRecipe({ inputs: ['a'], steps: [], output: { format: 'webm-av1', plays: 1 } }),
        {
          inputs: [one],
          outPath: 'C:\\o\\out.webm',
          ...(enc ? { av1Encoder: enc } : {})
        }
      ).args
    expect(av1()).toContain('libsvtav1')
    expect(av1('libaom-av1')).toContain('libaom-av1')
  })

  it('frames from stills: each input has its own whitelist, joined in order at the first’s size', () => {
    const r = checkRecipe({
      inputs: ['a', 'b', 'c'],
      frameMs: 250,
      steps: [],
      output: { format: 'webp', plays: 0 }
    })
    const ins = [
      { path: 'C:\\l\\1.png', width: 1000, height: 600 },
      { path: 'C:\\l\\2.png', width: 800, height: 800 },
      { path: 'C:\\l\\3.png', width: 1001, height: 601 }
    ]
    const b = buildArgs(r, { inputs: ins, outPath: 'C:\\o\\out.webp' })
    for (const f of ins) {
      const at = b.args.indexOf(f.path)
      expect(b.args.slice(at - 3, at)).toEqual(['-protocol_whitelist', 'file,pipe', '-i'])
    }
    const graph = b.args[b.args.indexOf('-filter_complex') + 1]
    expect(graph).toContain('scale=1000:600:force_original_aspect_ratio=decrease')
    expect(graph).toContain(
      '[f0][f1][f2]concat=n=3:v=1:a=0[c];[c]settb=1/1000,setpts=N*250,tpad=stop_mode=clone:stop_duration=0.250,fps=1000/250,trim=end=0.750[out]'
    )
    expect(b.args).toEqual(expect.arrayContaining(['-r', '1000/250']))
    expect(graph).not.toMatch(/C:\\/)
    expect(b.args).toEqual(
      expect.arrayContaining(['-c:v', 'libwebp_anim', '-loop', '0', '-q:v', '80'])
    )
    expect(b.expectedMs).toBe(750)
    expect(b.args.slice(-2)).toEqual(['-n', 'C:\\o\\out.webp'])
  })

  it('the largest recipe (60 stills, every option) fits the runner’s argument cap', () => {
    const ids = Array.from({ length: 60 }, (_, i) => `still-${i}`)
    const ins = ids.map((_, i) => ({
      path: `C:\\Users\\someone\\Pictures\\Image Studio\\a long folder name\\frame ${i}.png`,
      width: 1024,
      height: 1024
    }))
    for (const format of ['gif', 'webp', 'mp4', 'webm-vp9', 'webm-av1'] as const) {
      const r = checkRecipe({
        inputs: ids,
        frameMs: 100,
        steps: [
          { op: 'fps', fps: 24 },
          { op: 'scale', width: 512 }
        ],
        output: { format, plays: format === 'gif' || format === 'webp' ? 0 : 10, quality: 90 }
      })
      const b = buildArgs(r, { inputs: ins, outPath: 'C:\\o\\out.x' })
      expect(() => assertSafeArgs(b.args)).not.toThrow()
      expect(b.args.length).toBeLessThan(MAX_ARGS / 2)
      expect(b.args.reduce((n, a) => n + a.length + 3, 0)).toBeLessThan(MAX_COMMAND_LINE)
    }
  })

  it('what ffmpeg made is checked by its bytes', () => {
    expect(looksLike('gif', new Uint8Array(Buffer.from('GIF89a....')))).toBe(true)
    expect(looksLike('gif', new Uint8Array(Buffer.from('<html>')))).toBe(false)
    expect(looksLike('mp4', new Uint8Array(Buffer.from('\0\0\0\x18ftypisom')))).toBe(true)
  })
})

/** A harness with an animated GIF and two stills in the library, and the fake ffmpeg. */
async function setup(name: string, env: Record<string, string> = {}) {
  h = await chatHarness(name)
  const save = (bytes: Uint8Array, mime: string, title: string): Promise<Asset> =>
    h!.images.save({
      bytes,
      mime,
      sessionId: null,
      messageId: null,
      n: 1,
      prompt: title,
      imageRef: { provider: 'openai', model: 'gpt-image-2.6-flare' }
    })
  const gif = await save(sampleGif('kite', 9, 200), 'image/gif', 'a kite looping')
  const still1 = await save(
    encodePng(32, 24, () => [200, 0, 0, 255]),
    'image/png',
    'red frame'
  )
  const still2 = await save(
    encodePng(32, 24, () => [0, 0, 200, 255]),
    'image/png',
    'blue frame'
  )
  const ffmpeg = new FfmpegTool({
    dataDir: h.dataDir,
    allowDownload: () => () => undefined,
    fixtures: { exe: { file: process.execPath, prefix: [FAKE], env }, path: 'C:\\fake\\ffmpeg.exe' }
  })
  const convert = new ConvertService({
    dataDir: h.dataDir,
    db: h.db,
    images: h.images,
    ffmpeg,
    timeoutMs: 10_000
  })
  return { gif, still1, still2, convert }
}
const sha = async (p: string) =>
  createHash('sha256')
    .update(await readFile(p))
    .digest('hex')

describe('converting (fake ffmpeg)', () => {
  it('GIF → animated WebP: a new image, lineage convert, the original untouched', async () => {
    const { gif, convert } = await setup('convert-webp')
    const before = await sha(gif.path)
    const count = h!.db.assets.list().length
    const job = await convert.convert({
      inputs: [gif.id],
      steps: [],
      output: { format: 'webp', plays: 0 }
    })
    expect(job).toMatchObject({ state: 'done', progress: 1, label: 'Animated WebP' })
    const a = h!.db.assets.get(job.assetId!)!
    expect(a).toMatchObject({
      format: 'webp',
      mime: 'image/webp',
      animated: true,
      parentId: gif.id,
      lineage: { kind: 'convert', parentId: gif.id, inputIds: [gif.id] },
      name: 'a kite looping (Animated WebP)'
    })
    expect(a.imageRef).toBeUndefined()
    expect(a.cost).toBeUndefined()
    expect(a.path.startsWith(h!.library)).toBe(true)
    expect(a.path).toMatch(/\.webp$/)
    expect(h!.db.assets.list()).toHaveLength(count + 1)
    expect(await sha(gif.path)).toBe(before)
    expect(await readdir(join(h!.dataDir, CONVERT_TMP))).toEqual([])
  })

  it('MP4: a video asset, with a poster frame for its thumbnail', async () => {
    const { gif, convert } = await setup('convert-mp4')
    const job = await convert.convert({
      inputs: [gif.id],
      steps: [],
      output: { format: 'mp4', plays: 2 }
    })
    expect(job.state).toBe('done')
    const a = h!.db.assets.get(job.assetId!)!
    expect(a).toMatchObject({ format: 'mp4', mime: 'video/mp4', media: 'video', durationMs: 3600 })
    expect(await convert.posterOf(a.id)).toBeTruthy()
  })

  it('stills → GIF, in the order given', async () => {
    const { still1, still2, convert } = await setup('convert-frames')
    const job = await convert.convert({
      inputs: [still2.id, still1.id, still2.id],
      frameMs: 300,
      steps: [],
      output: { format: 'gif', plays: 0 }
    })
    expect(job.state).toBe('done')
    expect(h!.db.assets.get(job.assetId!)!.lineage).toEqual({
      kind: 'convert',
      parentId: still2.id,
      inputIds: [still2.id, still1.id, still2.id]
    })
  })

  it('the same conversion twice: two files, never overwritten', async () => {
    const { gif, convert } = await setup('convert-twice')
    const r = { inputs: [gif.id], steps: [], output: { format: 'gif', plays: 0 } }
    const a = await convert.convert(r)
    const b = await convert.convert(r)
    const pa = h!.db.assets.get(a.assetId!)!.path
    const pb = h!.db.assets.get(b.assetId!)!.path
    expect(pa).not.toBe(pb)
    expect(existsSync(pa) && existsSync(pb)).toBe(true)
  })

  it('ffmpeg fails: said, nothing in the library, its working folder gone', async () => {
    const { gif, convert } = await setup('convert-fail', { FAKE_FFMPEG: 'fail' })
    const count = h!.db.assets.list().length
    const job = await convert.convert({
      inputs: [gif.id],
      steps: [],
      output: { format: 'gif', plays: 0 }
    })
    expect(job.state).toBe('failed')
    expect(job.error).toMatch(/ffmpeg couldn’t convert it: Error while filtering/)
    expect(h!.db.assets.list()).toHaveLength(count)
    expect(await readdir(join(h!.dataDir, CONVERT_TMP))).toEqual([])
  })

  it('Cancel: stopped, nothing kept', async () => {
    const { gif, convert } = await setup('convert-cancel', { FAKE_FFMPEG: 'slow' })
    const count = h!.db.assets.list().length
    const job = await convert.start({
      inputs: [gif.id],
      steps: [],
      output: { format: 'gif', plays: 0 }
    })
    const done = new Promise<string>((r) =>
      convert.onChange((j) => j.id === job.id && j.state !== 'running' && r(j.state))
    )
    convert.cancel(job.id)
    expect(await done).toBe('cancelled')
    expect(h!.db.assets.list()).toHaveLength(count)
  })

  it('refused before it starts: a still alone, a missing image, no ffmpeg', async () => {
    const { still1, convert } = await setup('convert-refused')
    await expect(
      convert.start({ inputs: [still1.id], steps: [], output: { format: 'gif', plays: 0 } })
    ).rejects.toThrow(/doesn’t move/)
    await expect(
      convert.start({ inputs: ['nope-1'], steps: [], output: { format: 'gif', plays: 0 } })
    ).rejects.toThrow(/isn’t there/)
    const none = new ConvertService({
      dataDir: h!.dataDir,
      db: h!.db,
      images: h!.images,
      ffmpeg: new FfmpegTool({ dataDir: h!.dataDir, allowDownload: () => () => undefined })
    })
    const gif = h!.db.assets.list().find((a) => a.animated)!
    await expect(
      none.start({ inputs: [gif.id], steps: [], output: { format: 'gif', plays: 0 } })
    ).rejects.toThrow(/Set up ffmpeg first/)
  })

  it('after a crash: the half-done work is removed at start, nothing else', async () => {
    const { convert } = await setup('convert-sweep')
    await mkdir(join(h!.dataDir, CONVERT_TMP, 'old-job'), { recursive: true })
    await writeFile(join(h!.dataDir, CONVERT_TMP, 'old-job', 'out.gif'), 'half')
    await writeFile(join(h!.dataDir, 'keep.txt'), 'mine')
    expect(await convert.sweep()).toBe(1)
    expect(await readdir(join(h!.dataDir, CONVERT_TMP))).toEqual([])
    expect(existsSync(join(h!.dataDir, 'keep.txt'))).toBe(true)
  })
})
