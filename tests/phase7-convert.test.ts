// Phase 7: conversions. A recipe is checked against an allow-list and built
// into a fixed argument list (never a command line from anyone); ffmpeg (the
// fake, tools/fake-ffmpeg, which refuses unsafe argument lists) writes into
// the app's own working folder; the result is saved as a NEW image through
// the never-overwrite path, lineage "convert"; failures, Cancel and crashes
// leave nothing in the library. Fake servers and the fake ffmpeg only.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkRecipe, RecipeError } from '../src/shared/recipe'
import { buildArgs, looksLike, sniffInput } from '../src/main/media/recipe-args'
import { assertSafeArgs, MAX_ARGS, MAX_COMMAND_LINE } from '../src/main/media/ffmpeg-run'
import { ConvertService, CONVERT_TMP, sniffFile } from '../src/main/media/convert'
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
  const one = {
    path: 'C:\\lib\\kite.gif',
    demuxer: 'gif' as const,
    width: 1024,
    height: 1024,
    durationMs: 1800
  }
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
      // The demuxer from the file's bytes, never ffmpeg's guess.
      '-f',
      'gif',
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
      { path: 'C:\\l\\1.png', demuxer: 'png_pipe' as const, width: 1000, height: 600 },
      { path: 'C:\\l\\2.png', demuxer: 'png_pipe' as const, width: 800, height: 800 },
      { path: 'C:\\l\\3.png', demuxer: 'png_pipe' as const, width: 1001, height: 601 }
    ]
    const b = buildArgs(r, { inputs: ins, outPath: 'C:\\o\\out.webp' })
    for (const f of ins) {
      const at = b.args.indexOf(f.path)
      expect(b.args.slice(at - 5, at)).toEqual([
        '-protocol_whitelist',
        'file,pipe',
        '-f',
        'png_pipe',
        '-i'
      ])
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
      demuxer: 'png_pipe' as const,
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

describe('inputs are read as what their bytes are (review 4)', () => {
  const bytes = (...parts: (string | number[])[]): Uint8Array =>
    new Uint8Array(
      parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p, 'latin1')] : p))
    )
  const le32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, n >>> 24]
  const chunk = (type: string, len = 0): (string | number[])[] => [
    [len >>> 24, (len >> 16) & 255, (len >> 8) & 255, len & 255],
    type,
    new Array(len + 4).fill(0)
  ]
  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

  it('each format gets its own demuxer (an animation or a still)', () => {
    expect(sniffInput(sampleGif('kite', 9, 200))).toEqual({ demuxer: 'gif', moving: true })
    expect(sniffInput(sampleGif('one', 1, 200))).toEqual({ demuxer: 'gif', moving: false })
    expect(sniffInput(encodePng(4, 4, () => [0, 0, 0, 255]))).toEqual({
      demuxer: 'png_pipe',
      moving: false
    })
    const apng = bytes(PNG_SIG, ...chunk('IHDR', 13), ...chunk('acTL', 8), ...chunk('IDAT', 4))
    expect(sniffInput(apng)).toEqual({ demuxer: 'apng', moving: true })
    expect(sniffInput(bytes([0xff, 0xd8, 0xff, 0xe0], 'JFIF'))).toEqual({
      demuxer: 'jpeg_pipe',
      moving: false
    })
    const webp = (flags: number): Uint8Array =>
      bytes('RIFF', le32(30), 'WEBPVP8X', le32(10), [flags, 0, 0, 0], new Array(6).fill(0))
    expect(sniffInput(webp(0x02))).toEqual({ demuxer: 'webp_anim', moving: true })
    expect(sniffInput(webp(0x10))).toEqual({ demuxer: 'webp_pipe', moving: false })
    expect(sniffInput(bytes('RIFF', le32(20), 'WEBPVP8 ', le32(4), [0, 0, 0, 0]))).toEqual({
      demuxer: 'webp_pipe',
      moving: false
    })
    expect(sniffInput(bytes([0, 0, 0, 24], 'ftypisom'))).toEqual({ demuxer: 'mov', moving: true })
    expect(sniffInput(bytes([0x1a, 0x45, 0xdf, 0xa3]))).toEqual({
      demuxer: 'matroska',
      moving: true
    })
  })

  it('an APNG with large metadata before its animation header is still an APNG (fourth review)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'studio-sniff-'))
    try {
      const big = (...more: (string | number[])[]): Uint8Array =>
        bytes(PNG_SIG, ...chunk('IHDR', 13), ...chunk('tEXt', 80_000), ...more)
      const apng = join(dir, 'meta.png')
      await writeFile(apng, big(...chunk('acTL', 8), ...chunk('IDAT', 4)))
      expect(await sniffFile(apng)).toEqual({ demuxer: 'apng', moving: true })
      // The first 64 KB alone can't tell (that's why the file is read on).
      expect(sniffInput(big(...chunk('acTL', 8)).subarray(0, 64 * 1024))).toEqual({
        demuxer: 'png_pipe',
        moving: false
      })
      const still = join(dir, 'still.png')
      await writeFile(still, big(...chunk('IDAT', 4), ...chunk('acTL', 8)))
      expect(await sniffFile(still)).toEqual({ demuxer: 'png_pipe', moving: false })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('anything else is refused: a playlist or a concat list named .png never reaches ffmpeg', () => {
    for (const text of [
      '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\nC:/Users/someone/secret.txt\n',
      "ffconcat version 1.0\nfile 'C:/Users/someone/secret.txt'\n",
      '<svg xmlns="http://www.w3.org/2000/svg"/>',
      ''
    ])
      expect(sniffInput(Buffer.from(text)), text).toBeNull()
  })
})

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
      name: 'a kite looping (WebP)'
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

  it('Make animation refuses an animation among the stills (only its first frame would go; review 4)', async () => {
    const { gif, still1, convert } = await setup('convert-mixed')
    await expect(
      convert.start({
        inputs: [gif.id, still1.id],
        frameMs: 200,
        steps: [],
        output: { format: 'gif', plays: 0 }
      })
    ).rejects.toThrow(/Frames must be still images: “.*” moves/)
  })

  it('a file that isn’t really an image (a playlist named .png) never reaches ffmpeg (review 4)', async () => {
    const { still1, convert } = await setup('convert-disguised')
    // An import names it .png; its bytes are an HLS playlist pointing at another file.
    const fake = { ...still1, id: 'disguised-1', name: 'holiday' }
    await writeFile(still1.path, '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\nC:/Users/someone/secret.txt\n')
    h!.db.assets.put(fake)
    const job = await convert.convert({
      inputs: [still1.id, fake.id],
      frameMs: 200,
      steps: [],
      output: { format: 'gif', plays: 0 }
    })
    expect(job.state).toBe('failed')
    expect(job.error).toMatch(/isn’t a GIF, PNG, JPEG, WebP, MP4 or WebM file/)
    expect(await readdir(join(h!.dataDir, CONVERT_TMP))).toEqual([])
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
    const job = '0f8fad5b-d9cb-469f-a165-70867728950e'
    await mkdir(join(h!.dataDir, CONVERT_TMP, job), { recursive: true })
    await writeFile(join(h!.dataDir, CONVERT_TMP, job, 'out.gif'), 'half')
    // Not a conversion's folder (its name isn't a job id): left alone.
    await mkdir(join(h!.dataDir, CONVERT_TMP, 'not-a-job'))
    await writeFile(join(h!.dataDir, 'keep.txt'), 'mine')
    expect(await convert.sweep()).toBe(1)
    expect(await readdir(join(h!.dataDir, CONVERT_TMP))).toEqual(['not-a-job'])
    expect(existsSync(join(h!.dataDir, 'keep.txt'))).toBe(true)
  })

  it('a convert-tmp that is a junction to another folder: nothing there is touched (review 4)', async () => {
    const { convert, gif } = await setup('convert-junction')
    // Someone's shared scratch folder, with a folder named like a job.
    const shared = join(h!.dir, 'shared-scratch')
    const job = '0f8fad5b-d9cb-469f-a165-70867728950e'
    await mkdir(join(shared, job), { recursive: true })
    await writeFile(join(shared, job, 'theirs.txt'), 'not the app’s')
    await writeFile(join(shared, 'notes.txt'), 'not the app’s')
    await rm(join(h!.dataDir, CONVERT_TMP), { recursive: true, force: true })
    await symlink(shared, join(h!.dataDir, CONVERT_TMP), 'junction')
    expect(await convert.sweep()).toBe(0)
    expect(existsSync(join(shared, job, 'theirs.txt'))).toBe(true)
    expect(existsSync(join(shared, 'notes.txt'))).toBe(true)
    // And a conversion won't work in it.
    const done = await convert.convert({
      inputs: [gif.id],
      steps: [],
      output: { format: 'webp', plays: 0 }
    })
    expect(done).toMatchObject({ state: 'failed' })
    expect(done.error).toMatch(/isn’t the app’s own folder/)
    expect(await readdir(shared)).toEqual([job, 'notes.txt'].sort())
  })
})
