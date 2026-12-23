// Videos keep their size, length, frame rate and frames, read with the app's
// own ffmpeg (real-data check of PR #20: videos had no size, so plans took
// them as 1024 × 1024 and a contact sheet of a 512 px clip came out 4096 px).

import { drawsFine } from './helpers'
import { afterEach, describe, expect, it } from 'vitest'
import { checkRecipe } from '../src/shared/recipe'
import { planInputOf, planOf } from '../src/shared/recipe-plan'
import { parseVideoInfo, videoInfoArgs } from '../src/main/media/video-info'
import { CONVERT_MEDIA, mediaTools } from '../src/main/tools/media-tools'
import { convertHarness, type ConvertHarness } from './convert-harness'
import { called, until } from './until'

let c: ConvertHarness | undefined
afterEach(async () => {
  await c?.h.close()
  c = undefined
})

// What the pinned n9.0.2 LGPL build printed for two of the app's own videos (2026-11-23).
const MP4_ERR = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'C:\\lib\\slideshow.mp4':
  Duration: 00:00:03.30, start: 0.000000, bitrate: 3616 kb/s
  Stream #0:0[0x1](und): Video: h264 (Constrained Baseline) (avc1 / 0x31637661), yuv420p(progressive), 1024x1024, 3613 kb/s, SAR 1:1 DAR 1:1, 30 fps, 30 tbr, 15360 tbn (default)
Stream mapping:
  Stream #0:0 -> #0:0 (copy)
  Stream #0:0(und): Video: h264 (Constrained Baseline) (avc1 / 0x31637661), yuv420p(progressive), 1024x1024 [SAR 1:1 DAR 1:1], q=2-31, 3613 kb/s, 30 fps, 30 tbr, 15360 tbn (default)
`
const WEBM_ERR = `Input #0, matroska,webm, from 'C:\\lib\\kite.webm':
  Duration: 00:00:02.95, start: 0.000000, bitrate: 897 kb/s
  Stream #0:0: Video: av1 (libdav1d) (Main), yuv420p(tv, progressive), 2048x2048 [SAR 1:1 DAR 1:1], 60 fps, 60 tbr, 1k tbn
`
const progress = (frames: number, us: number) =>
  `frame=${frames - 10}\nout_time_us=${us - 100000}\nprogress=continue\nframe=${frames}\nout_time_us=${us}\nprogress=end\n`

const MP4 = new Uint8Array(
  Buffer.from('00000018667479706973366d0000020069736f6d6d7034310000000866726565', 'hex')
)

describe('a video’s facts from ffmpeg’s own output', () => {
  it('reads size, length, rate and frames (the codec tag 0x31637661 is not a size)', () => {
    expect(parseVideoInfo(progress(99, 3_300_000), MP4_ERR)).toEqual({
      width: 1024,
      height: 1024,
      durationMs: 3300,
      fps: 30,
      frames: 99
    })
    expect(parseVideoInfo(progress(177, 2_949_000), WEBM_ERR)).toEqual({
      width: 2048,
      height: 2048,
      durationMs: 2950,
      fps: 60,
      frames: 177
    })
    expect(parseVideoInfo('', 'Input #0, mov, from x:\n')).toBeNull()
  })

  it('reads without decoding or writing anything, from the forced demuxer', () => {
    const a = videoInfoArgs('C:\\lib\\a.mp4', 'mov')
    expect(a.slice(-9)).toEqual([
      '-i',
      'C:\\lib\\a.mp4',
      '-map',
      '0:v:0',
      '-c',
      'copy',
      '-f',
      'null',
      '-'
    ])
    expect(a).toContain('-nostdin')
    expect(a.slice(a.indexOf('-protocol_whitelist'), a.indexOf('-protocol_whitelist') + 4)).toEqual(
      ['-protocol_whitelist', 'file,pipe', '-f', 'mov']
    )
  })
})

describe('videos the app makes or converts keep their facts', () => {
  it('a new MP4 is saved with its size, length, rate and frames', async () => {
    c = await convertHarness('video-info-new', { FAKE_FFMPEG_VIDEO: '512x288@30/3600' })
    const job = await c.convert.convert({
      inputs: [c.gif.id],
      steps: [],
      output: { format: 'mp4', plays: 2 }
    })
    expect(job.state).toBe('done')
    expect(c.h.db.assets.get(job.assetId!)).toMatchObject({
      media: 'video',
      width: 512,
      height: 288,
      durationMs: 3600,
      fps: 30,
      frames: 108
    })
  })

  it('an older video with no size is read before it’s converted, and its record is filled in', async () => {
    c = await convertHarness('video-info-old', { FAKE_FFMPEG_VIDEO: '512x512@30/3000' })
    const old = await c.save(MP4, 'video/mp4', 'an older clip')
    expect(old.width).toBeUndefined()
    // Before: taken as 1024 × 1024, so a 4 × 3 sheet's cells were 1024 px (2× the clip).
    const sheet = checkRecipe({
      inputs: [old.id],
      steps: [],
      output: { format: 'png', plays: 1, pick: { mode: 'sheet', cols: 4, rows: 3 } }
    })
    expect(planOf(sheet, [planInputOf(old)]).width).toBe(4096)
    const job = await c.convert.convert(sheet)
    expect(job.state).toBe('done')
    const now = c.h.db.assets.get(old.id)!
    expect(now).toMatchObject({ width: 512, height: 512, durationMs: 3000, fps: 30, frames: 90 })
    // Now: never bigger than the clip (4 cells of 512).
    expect(planOf(sheet, [planInputOf(now)])).toMatchObject({ width: 2048, height: 1536 })
  })

  // Review of PR #20: the plan was checked against the record before the video
  // was read, so a 3 s clip with no recorded length (taken as 1 s) refused a
  // trim from 2 s ("starts after the end") and was never read.
  it('an older video is read before its plan is checked: a trim past 1 s is accepted', async () => {
    c = await convertHarness('video-info-trim', { FAKE_FFMPEG_VIDEO: '512x512@30/3000' })
    const trim = (id: string) => ({
      inputs: [id],
      steps: [{ op: 'trim', startMs: 2000, endMs: 2800 }],
      output: { format: 'gif', plays: 0 }
    })
    const a = await c.save(MP4, 'video/mp4', 'an older clip')
    expect(() => planOf(checkRecipe(trim(a.id)), [planInputOf(a)])).toThrow(/starts after the end/)
    const job = await c.convert.convert(trim(a.id))
    expect(job).toMatchObject({ state: 'done' })
    expect(c.h.db.assets.get(a.id)).toMatchObject({ width: 512, height: 512, durationMs: 3000 })
    // A preview reads it first too.
    const b = await c.save(MP4, 'video/mp4', 'another older clip')
    await expect(c.convert.preview(trim(b.id), 'p-1')).resolves.toMatchObject({
      mime: 'image/gif'
    })
    // The panel gets its images with the real numbers (its checks use them).
    const d = await c.save(MP4, 'video/mp4', 'a third older clip')
    const [ready] = await c.convert.prepareAssets([d.id])
    expect(ready).toMatchObject({ id: d.id, durationMs: 3000, width: 512, fps: 30 })
    expect(() => planOf(checkRecipe(trim(d.id)), [planInputOf(ready)])).not.toThrow()
  })
})

// Review 6 of PR #20: the read had a signal nobody aborted and wasn't tracked,
// so quitting could leave its ffmpeg running, and a Stop during it was missed
// (the conversion then started and saved a result).
describe('reading an older video: quitting and Stop end it', () => {
  const reading = (x: ConvertHarness, id: string): Promise<void> | undefined =>
    (x.convert as unknown as { reading: Map<string, Promise<void>> }).reading.get(id)
  /** 'ended' once it has settled, however it ended (the test's own limit is the only one). */
  const settles = (p: Promise<unknown>): Promise<'ended' | 'still running'> =>
    p.then(
      () => 'ended' as const,
      () => 'ended' as const
    )
  /**
   * The video's read (ffmpeg's part, stubbed) held until the test lets it go:
   * it never ends by itself, so a wait that ends while it's held was ended by
   * Stop, never by the read.
   */
  const holdRead = (x: ConvertHarness): { release(): void; ended(): boolean } => {
    let release!: () => void
    let ended = false
    const held = new Promise<void>((r) => (release = r)).then(() => {
      ended = true
    })
    ;(x.convert as unknown as { readVideoFacts: () => Promise<void> }).readVideoFacts = () => held
    holds.push(release)
    return { release, ended: () => ended }
  }
  // A test that fails while its read is held lets it go before the harness closes.
  let holds: (() => void)[] = []
  afterEach(() => {
    for (const release of holds) release()
    holds = []
  })
  /** A video's read began: the conversion service noted it. */
  const readBegan = (x: ConvertHarness) =>
    called((x.convert as unknown as { reading: Map<string, Promise<void>> }).reading, 'set')
  const gifOf = (id: string) => ({ inputs: [id], steps: [], output: { format: 'gif', plays: 0 } })

  it('quitting ends a read under way (its ffmpeg is stopped), and starts no other', async () => {
    c = await convertHarness('video-info-quit', { FAKE_FFMPEG: 'video-hang' })
    const a = await c.save(MP4, 'video/mp4', 'an older clip')
    const b = await c.save(MP4, 'video/mp4', 'another older clip')
    const started = c.convert.start({ ...gifOf(a.id), kind: 'join', inputs: [a.id, b.id] })
    await until(
      'the video’s read to begin',
      () => expect(reading(c!, a.id)).toBeDefined(),
      readBegan(c)
    )
    const read = reading(c, a.id)!
    // Quitting stops the read's ffmpeg at once (the signal it runs with), and
    // the read then ends (this fake ffmpeg never ends a read by itself).
    const readStop = (c.convert as unknown as { readStop: AbortController }).readStop.signal
    expect(readStop.aborted).toBe(false)
    const closing = c.convert.close()
    expect(readStop.aborted).toBe(true)
    await closing
    expect(await settles(read)).toBe('ended')
    await expect(started).rejects.toThrow(/closing/)
    // The second video was never read.
    expect(reading(c, b.id)).toBeUndefined()
    expect(c.h.db.assets.get(b.id)!.durationMs).toBeUndefined()
  })

  it('Stop while it reads: nothing starts, nothing is saved (conversions and previews)', async () => {
    c = await convertHarness('video-info-stop', { FAKE_FFMPEG: 'video-hang' })
    const a = await c.save(MP4, 'video/mp4', 'an older clip')
    const count = c.h.db.assets.list().length
    const read = holdRead(c)
    const stop = new AbortController()
    const started = c.convert.start(gifOf(a.id), { signal: stop.signal })
    await until(
      'the video’s read to begin',
      () => expect(reading(c!, a.id)).toBeDefined(),
      readBegan(c)
    )
    stop.abort()
    await expect(started).rejects.toThrow(/Stopped/)
    // Stop ended the wait itself: the read is still held.
    expect(read.ended()).toBe(false)
    expect(c.convert.list()).toEqual([])
    // A preview's Stop covers the read too.
    const preview = c.convert.preview(gifOf(a.id), 'p-1')
    c.convert.cancelPreview('p-1')
    await expect(preview).rejects.toThrow(/Stopped/)
    expect(read.ended()).toBe(false)
    expect(c.h.db.assets.list()).toHaveLength(count)
    read.release()
    await c.convert.close()
  })

  it('the chat’s convert_media: Stop during the read ends it as stopped, never saved', async () => {
    c = await convertHarness('video-info-tool', { FAKE_FFMPEG: 'video-hang' })
    const a = await c.save(MP4, 'video/mp4', 'an older clip')
    const count = c.h.db.assets.list().length
    const tool = mediaTools({
      convert: () => c!.convert,
      ffmpeg: () => c!.ffmpeg,
      checkSvg: drawsFine
    }).find((t) => t.name === CONVERT_MEDIA)!
    const read = holdRead(c)
    const stop = new AbortController()
    const run = tool.run(gifOf(a.id), {
      signal: stop.signal,
      onProgress: () => undefined
    } as never)
    await until(
      'the video’s read to begin',
      () => expect(reading(c!, a.id)).toBeDefined(),
      readBegan(c)
    )
    stop.abort()
    await expect(run).rejects.toMatchObject({ info: { kind: 'cancelled', title: 'Stopped' } })
    // Stop ended it, not the read: the read is still held.
    expect(read.ended()).toBe(false)
    expect(c.convert.list()).toEqual([])
    expect(c.h.db.assets.list()).toHaveLength(count)
    // Already stopped before it runs: nothing is even read.
    await expect(
      tool.run(gifOf(a.id), { signal: stop.signal, onProgress: () => undefined } as never)
    ).rejects.toMatchObject({ info: { kind: 'cancelled' } })
    read.release()
    await c.convert.close()
  })
})

describe('a video’s sound (Phase 9b)', () => {
  it('a sound track is noted; a silent video has none', () => {
    const head = `Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'clip.mp4':\n  Duration: 00:00:05.00, start: 0.000000, bitrate: 900 kb/s\n  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1280x720, 24 fps, 24 tbr\n`
    const sound = `${head}  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, stereo, fltp\n`
    expect(parseVideoInfo('frame=120\n', sound)?.audio).toBe(true)
    expect(parseVideoInfo('frame=120\n', head)?.audio).toBeUndefined()
  })
})
