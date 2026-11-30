// Phase 9b, PR B: sound in conversions. The recipe's rules (mute, volume, an
// audio track; MP4 and WebM only), what the plan does with a clip's own sound
// (kept through trim and fade, dropped with a note otherwise), the arguments
// (aac / libopus, the audio chain, the track as a forced-demuxer input), audio
// files (by their bytes, probed, copied into the app's uploads, out of All),
// and a missing encoder refused with why. Fake ffmpeg only: nothing real runs.

import { existsSync } from 'node:fs'
import { open, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Asset } from '../src/shared/entities'
import { checkRecipe, RecipeError } from '../src/shared/recipe'
import { describeRecipe, planOf, previewRecipe, type PlanInput } from '../src/shared/recipe-plan'
import { audioProblem } from '../src/shared/ffmpeg'
import { panelRecipe, applyRecipe, NO_EXTRAS } from '../src/shared/convert-panel'
import { DEFAULT_ANIMATION } from '../src/shared/recipe'
import { buildArgs, type InputFile } from '../src/main/media/recipe-args'
import { parseAudioInfo, sniffAudio } from '../src/main/media/audio-file'
import { runQuery } from '../src/main/gallery/query'
import { RPC } from '../src/main/phone/rpc'
import { convertHarness, type ConvertHarness } from './convert-harness'
import { makeTemp, removeTemp } from './helpers'

const MP4 = (steps: unknown[], extra: Record<string, unknown> = {}) =>
  checkRecipe({ inputs: ['v-1'], steps, output: { format: 'mp4', plays: 1 }, ...extra })
const CLIP: PlanInput = {
  width: 640,
  height: 360,
  moving: true,
  durationMs: 5000,
  fps: 24,
  audio: true
}
const SILENT: PlanInput = { ...CLIP, audio: false }

describe('the recipe: sound steps, checked', () => {
  it('mute, volume and an audio track for MP4 and WebM only', () => {
    expect(MP4([{ op: 'mute' }]).steps).toEqual([{ op: 'mute' }])
    expect(MP4([{ op: 'volume', db: -6 }]).steps).toEqual([{ op: 'volume', db: -6 }])
    expect(MP4([{ op: 'audio', assetId: 'a-1' }]).steps).toEqual([
      { op: 'audio', assetId: 'a-1', startMs: 0, fadeInMs: 0, fadeOutMs: 0, db: 0 }
    ])
    for (const format of ['webm-vp9', 'webm-av1'])
      expect(() =>
        checkRecipe({ inputs: ['v-1'], steps: [{ op: 'mute' }], output: { format, plays: 1 } })
      ).not.toThrow()
    for (const format of ['gif', 'webp', 'apng', 'png', 'jpeg', 'webp-still', 'avif'])
      expect(() =>
        checkRecipe({ inputs: ['v-1'], steps: [{ op: 'mute' }], output: { format, plays: 1 } })
      ).toThrow(/has no sound: mute, volume and an audio track are for MP4 and WebM/)
  })

  it('values in their ranges, one way to set the sound', () => {
    expect(() => MP4([{ op: 'volume', db: -31 }])).toThrow(/between -30 and 20/)
    expect(() => MP4([{ op: 'volume', db: 21 }])).toThrow(/between -30 and 20/)
    expect(() => MP4([{ op: 'volume', db: 0 }])).toThrow(/other than 0/)
    expect(() => MP4([{ op: 'audio', assetId: 'a-1', fadeInMs: 5001 }])).toThrow(
      /between 0 and 5000/
    )
    expect(() => MP4([{ op: 'audio', assetId: 'a-1', db: 25 }])).toThrow(/between -30 and 20/)
    expect(() => MP4([{ op: 'audio', assetId: '../x' }])).toThrow(/Pick an audio file/)
    expect(() => MP4([{ op: 'audio', assetId: 'a-1' }, { op: 'mute' }])).toThrow(
      /replaces the clip’s sound/
    )
    expect(() => MP4([{ op: 'mute' }, { op: 'volume', db: 3 }])).toThrow(/mute or a volume/)
  })
})

describe('the plan: what happens to a clip’s own sound', () => {
  it('kept through trim and fade; dropped, with a note, by speed, reverse, boomerang, smoothing and repeats', () => {
    expect(planOf(MP4([]), [CLIP]).sound).toBe('clip')
    expect(
      planOf(
        MP4([
          { op: 'trim', startMs: 500, endMs: 2500 },
          { op: 'fade', inMs: 300, outMs: 300 }
        ]),
        [CLIP]
      )
    ).toMatchObject({ sound: 'clip', durationMs: 2000 })
    expect(planOf(MP4([]), [SILENT]).sound).toBe('none')
    const cases: [unknown[], Record<string, unknown>, RegExp][] = [
      [[{ op: 'speed', factor: 2 }], {}, /a speed change/],
      [[{ op: 'reverse' }], {}, /reverse/],
      [[{ op: 'boomerang' }], {}, /boomerang/],
      [[{ op: 'interpolate', fps: 30 }], {}, /smoothing/],
      [[], { output: { format: 'mp4', plays: 2 } }, /repeating it/]
    ]
    for (const [steps, extra, why] of cases) {
      const p = planOf(MP4(steps, extra), [CLIP])
      expect(p.sound).toBe('none')
      expect(p.soundNote).toMatch(why)
      expect(p.soundNote).toMatch(/^The clip’s sound is dropped/)
    }
    // A silent clip: nothing to say.
    expect(planOf(MP4([{ op: 'speed', factor: 2 }]), [SILENT]).soundNote).toBeUndefined()
    // Muted: no sound, nothing dropped to say.
    expect(planOf(MP4([{ op: 'mute' }, { op: 'speed', factor: 2 }]), [CLIP])).toMatchObject({
      sound: 'none'
    })
    expect(planOf(MP4([{ op: 'mute' }]), [CLIP]).soundNote).toBeUndefined()
  })

  it('join and side by side drop it with a note; an audio track works for any of them', () => {
    const join2 = checkRecipe({
      kind: 'join',
      inputs: ['v-1', 'v-2'],
      steps: [],
      output: { format: 'webm-vp9', plays: 1 }
    })
    expect(planOf(join2, [CLIP, CLIP])).toMatchObject({
      sound: 'none',
      soundNote: expect.stringMatching(/joining clips/)
    })
    const grid = checkRecipe({
      kind: 'stack',
      layout: 'grid',
      inputs: ['v-1', 'v-2', 'v-3'],
      steps: [],
      output: { format: 'mp4', plays: 1 }
    })
    expect(planOf(grid, [CLIP, CLIP, CLIP]).soundNote).toMatch(/a grid/)
    const withTrack = checkRecipe({ ...join2, steps: [{ op: 'audio', assetId: 'a-1' }] })
    expect(planOf(withTrack, [CLIP, CLIP])).toMatchObject({ sound: 'track' })
    expect(planOf(withTrack, [CLIP, CLIP]).soundNote).toBeUndefined()
    // A slideshow of stills: an audio track gives it sound.
    const slides = checkRecipe({
      inputs: ['s-1', 's-2'],
      frameMs: 1000,
      crossfadeMs: 200,
      steps: [{ op: 'audio', assetId: 'a-1' }],
      output: { format: 'mp4', plays: 1 }
    })
    const still: PlanInput = { width: 64, height: 64, moving: false }
    expect(planOf(slides, [still, still]).sound).toBe('track')
  })

  it('a volume change with no sound to change is refused, with why', () => {
    expect(() =>
      planOf(
        MP4([
          { op: 'volume', db: 3 },
          { op: 'speed', factor: 2 }
        ]),
        [CLIP]
      )
    ).toThrow(/a speed change doesn’t keep it\. Leave out the volume change/)
    expect(() => planOf(MP4([{ op: 'volume', db: 3 }]), [SILENT])).toThrow(RecipeError)
  })

  it('in words on the chat’s card; never in a preview (an animated WebP)', () => {
    expect(describeRecipe(MP4([{ op: 'volume', db: 6 }]))).toBe('MP4 (H.264) · volume +6 dB')
    expect(
      describeRecipe(MP4([{ op: 'audio', assetId: 'a-1', startMs: 2000, fadeOutMs: 1000, db: -3 }]))
    ).toBe('MP4 (H.264) · sound from an audio file, from 2 s, -3 dB, fade out 1 s')
    expect(describeRecipe(MP4([{ op: 'mute' }]))).toBe('MP4 (H.264) · no sound')
    const r = MP4([{ op: 'audio', assetId: 'a-1' }])
    const p = previewRecipe(r, planOf(r, [CLIP]))
    expect(p.recipe.steps.some((s) => s.op === 'audio')).toBe(false)
    expect(() => checkRecipe(p.recipe)).not.toThrow()
  })
})

describe('the arguments', () => {
  const clip: InputFile = { ...CLIP, path: 'C:\\data\\v.mp4', demuxer: 'mov' }
  const at = (args: string[], flag: string) => args[args.indexOf(flag) + 1]

  it('MP4: the clip’s sound through ffmpeg’s own AAC, trimmed, faded and padded to the video', () => {
    const r = MP4([
      { op: 'trim', startMs: 500, endMs: 2500 },
      { op: 'fade', inMs: 300, outMs: 400 },
      { op: 'volume', db: -6 }
    ])
    const { args } = buildArgs(r, { inputs: [clip], outPath: 'C:\\t\\out.mp4' })
    expect(at(args, '-c:a')).toBe('aac')
    expect(args).not.toContain('-an')
    expect(args.join(' ')).toContain('-map [out] -map [aout]')
    expect(at(args, '-filter_complex')).toContain(
      '[0:a]atrim=start=0.500:end=2.500,asetpts=PTS-0.500/TB,volume=-6dB,apad,atrim=end=2.000,afade=t=in:st=0:d=0.300,afade=t=out:st=1.600:d=0.400[aout]'
    )
  })

  it('WebM: Opus; dropped or muted sound: -an and no audio chain', () => {
    const webm = checkRecipe({
      inputs: ['v-1'],
      steps: [],
      output: { format: 'webm-vp9', plays: 1 }
    })
    expect(at(buildArgs(webm, { inputs: [clip], outPath: 'C:\\t\\o.webm' }).args, '-c:a')).toBe(
      'libopus'
    )
    const av1 = checkRecipe({ ...webm, output: { format: 'webm-av1', plays: 1 } })
    expect(at(buildArgs(av1, { inputs: [clip], outPath: 'C:\\t\\o.webm' }).args, '-c:a')).toBe(
      'libopus'
    )
    for (const r of [MP4([{ op: 'mute' }]), MP4([{ op: 'speed', factor: 2 }])]) {
      const { args } = buildArgs(r, { inputs: [clip], outPath: 'C:\\t\\o.mp4' })
      expect(args).toContain('-an')
      expect(args).not.toContain('-c:a')
      expect(args).not.toContain('[aout]')
    }
    const silent = buildArgs(MP4([]), {
      inputs: [{ ...clip, audio: false }],
      outPath: 'C:\\t\\o.mp4'
    })
    expect(silent.args).toContain('-an')
  })

  it('an audio track: read last, its demuxer forced, files only; from its start, faded, cut to the video', () => {
    const r = MP4([
      { op: 'audio', assetId: 'a-1', startMs: 1500, fadeInMs: 500, fadeOutMs: 1000, db: 4 },
      { op: 'trim', startMs: 0, endMs: 3000 }
    ])
    const { args } = buildArgs(r, {
      inputs: [clip],
      outPath: 'C:\\t\\o.mp4',
      audioTrack: { path: 'C:\\data\\uploads\\a.mp3', demuxer: 'mp3' }
    })
    const i = args.lastIndexOf('-i')
    expect(args.slice(i - 4, i + 2)).toEqual([
      '-protocol_whitelist',
      'file,pipe',
      '-f',
      'mp3',
      '-i',
      'C:\\data\\uploads\\a.mp3'
    ])
    expect(at(args, '-filter_complex')).toContain(
      '[1:a]atrim=start=1.500,asetpts=PTS-STARTPTS,volume=4dB,apad,atrim=end=3.000,afade=t=in:st=0:d=0.500,afade=t=out:st=2.000:d=1.000[aout]'
    )
    expect(at(args, '-filter_complex')).not.toContain('[0:a]')
    expect(at(args, '-c:a')).toBe('aac')
    // A track step needs its file, and a file needs its step.
    expect(() => buildArgs(r, { inputs: [clip], outPath: 'C:\\t\\o.mp4' })).toThrow(/missing/)
    expect(() =>
      buildArgs(MP4([]), {
        inputs: [clip],
        outPath: 'C:\\t\\o.mp4',
        audioTrack: { path: 'C:\\a.mp3', demuxer: 'mp3' }
      })
    ).toThrow(/without an audio step/)
  })

  it('a missing encoder is said in words', () => {
    expect(
      audioProblem({ gif: true, webp: true, h264: true, vp9: true, av1: true, aac: false }, 'aac')
    ).toMatch(/AAC encoder \(aac\).*mute the sound, or pick WebM/)
    expect(
      audioProblem({ gif: true, webp: true, h264: true, vp9: true, av1: true, opus: false }, 'opus')
    ).toMatch(/Opus encoder \(libopus\)/)
    expect(
      audioProblem({ gif: true, webp: true, h264: true, vp9: true, av1: true }, 'aac')
    ).toBeNull()
  })
})

describe('the panel’s sound settings', () => {
  it('make the steps for MP4 / WebM only, and come back from a preset', () => {
    const x = {
      ...NO_EXTRAS,
      track: { assetId: 'a-1', startMs: 1000, fadeInMs: 0, fadeOutMs: 500, db: -2 }
    }
    const mp4 = panelRecipe('convert', ['v-1'], { ...DEFAULT_ANIMATION, format: 'mp4' }, null, x)
    expect(mp4.steps).toContainEqual({ op: 'audio', ...x.track })
    const gif = panelRecipe('convert', ['v-1'], { ...DEFAULT_ANIMATION, format: 'gif' }, null, x)
    expect(gif.steps.some((s) => s.op === 'audio')).toBe(false)
    expect(applyRecipe(mp4, DEFAULT_ANIMATION, NO_EXTRAS).x.track).toEqual(x.track)
    const muted = panelRecipe(
      'convert',
      ['v-1'],
      { ...DEFAULT_ANIMATION, format: 'webm-vp9' },
      null,
      {
        ...NO_EXTRAS,
        mute: true
      }
    )
    expect(muted.steps).toEqual([{ op: 'mute' }])
  })
})

describe('audio files: what they are, from their bytes', () => {
  const id3 = (rest: number[]) =>
    new Uint8Array([...Buffer.from('ID3'), 3, 0, 0, 0, 0, 0, 0, ...rest])
  it('MP3, AAC, WAV, M4A, Ogg / Opus, FLAC; anything else is refused', () => {
    expect(sniffAudio(id3([0xff, 0xfb, 0x90, 0]))?.demuxer).toBe('mp3')
    expect(sniffAudio(new Uint8Array([0xff, 0xfb, 0x90, 0]))).toMatchObject({
      demuxer: 'mp3',
      ext: 'mp3'
    })
    expect(sniffAudio(new Uint8Array([0xff, 0xf1, 0x50, 0x80]))).toMatchObject({
      demuxer: 'aac',
      ext: 'aac'
    })
    expect(sniffAudio(id3([0xff, 0xf1, 0x50, 0x80]))?.demuxer).toBe('aac')
    const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt ')])
    expect(sniffAudio(wav)).toMatchObject({ demuxer: 'wav', mime: 'audio/wav' })
    const m4a = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypM4A ')])
    expect(sniffAudio(m4a)).toMatchObject({ demuxer: 'mov', ext: 'm4a', mime: 'audio/mp4' })
    const opus = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24), Buffer.from('OpusHead')])
    expect(sniffAudio(opus)).toMatchObject({ demuxer: 'ogg', ext: 'opus' })
    expect(sniffAudio(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(40)]))?.ext).toBe('ogg')
    expect(sniffAudio(Buffer.from('fLaC\0\0\0\x22'))).toMatchObject({ demuxer: 'flac' })
    expect(sniffAudio(Buffer.from('89504e470d0a1a0a', 'hex'))).toBeNull()
    expect(sniffAudio(Buffer.from('#EXTM3U\nhttp://x/a.mp3'))).toBeNull()
    expect(sniffAudio(new Uint8Array(0))).toBeNull()
  })

  it('ffmpeg’s read: its length; cover art isn’t a video, a moving picture is', () => {
    const art =
      "Input #0, mp3, from 'a.mp3':\n  Duration: 00:03:05.20, start: 0\n  Stream #0:0: Audio: mp3, 44100 Hz\n  Stream #0:1: Video: mjpeg (Baseline), yuvj420p, 500x500 (attached pic)\n"
    expect(parseAudioInfo('out_time_us=185100000\n', art)).toEqual({
      durationMs: 185100,
      video: false
    })
    expect(parseAudioInfo('', art)).toEqual({ durationMs: 185200, video: false })
    expect(
      parseAudioInfo('', '  Stream #0:0: Video: h264, 320x240\n  Stream #0:1: Audio: aac\n')?.video
    ).toBe(true)
    expect(parseAudioInfo('', '  Stream #0:0: Video: h264, 320x240\n')).toBeNull()
  })
})

describe('the service (fake ffmpeg)', () => {
  let c: ConvertHarness | undefined
  let dir: string | undefined
  afterEach(async () => {
    await c?.h.close()
    c = undefined
    await removeTemp(dir)
    dir = undefined
  })
  const MP3 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(400)])
  const pick = async (name: string, bytes: Uint8Array): Promise<string> => {
    dir ??= await makeTemp('audio-pick')
    const p = join(dir, name)
    await writeFile(p, bytes)
    return p
  }
  /** A clip with sound: the kite as an MP4 (fake), its record saying it has sound. */
  const clip = async (h: ConvertHarness): Promise<Asset> => {
    const j = await h.convert.convert({
      inputs: [h.gif.id],
      steps: [],
      output: { format: 'mp4', plays: 1 }
    })
    const v = { ...h.h.db.assets.get(j.assetId!)!, audio: true }
    h.h.db.assets.put(v)
    return v
  }

  it('adds an audio file: checked, a copy in the app’s uploads; yours is only read; once', async () => {
    c = await convertHarness('audio-add')
    const p = await pick('My Song.mp3', MP3)
    const a = await c.convert.addAudio(p)
    expect(a).toMatchObject({
      media: 'audio',
      source: 'upload',
      name: 'My Song',
      originalName: 'My Song.mp3',
      mime: 'audio/mpeg',
      format: 'mp3',
      durationMs: 4000,
      bytes: MP3.byteLength
    })
    expect(a.path).toBe(join(c.h.dataDir, 'uploads', `${a.id}.mp3`))
    expect(await readFile(a.path)).toEqual(MP3)
    expect(await readFile(p)).toEqual(MP3)
    // The same file again: the copy the app has.
    expect((await c.convert.addAudio(p)).id).toBe(a.id)
    expect(c.convert.findAudio('latest')?.id).toBe(a.id)
    expect(c.convert.findAudio('my song')?.id).toBe(a.id)
    expect(c.convert.findAudio('nope')).toBeUndefined()
    // Nothing left in the app's working folder.
    const tmp = join(c.h.dataDir, 'convert-tmp')
    expect(existsSync(tmp) ? await readdir(tmp) : []).toEqual([])
  })

  it('refuses: another extension, other bytes, too large, no sound, a video, too long', async () => {
    c = await convertHarness('audio-refuse')
    await expect(c.convert.addAudio(await pick('a.exe', MP3))).rejects.toThrow(/Pick an MP3/)
    await expect(
      c.convert.addAudio(await pick('fake.mp3', Buffer.from('89504e470d0a1a0a00000000', 'hex')))
    ).rejects.toThrow(/isn’t an audio file/)
    await expect(c.convert.addAudio(await pick('empty.wav', new Uint8Array(0)))).rejects.toThrow(
      /empty/
    )
    const big = join((dir ??= await makeTemp('audio-pick')), 'big.flac')
    const fh = await open(big, 'w')
    await fh.truncate(100 * 1024 * 1024 + 1)
    await fh.close()
    await expect(c.convert.addAudio(big)).rejects.toThrow(/too large .* at most 100 MB/)
    for (const [env, why] of [
      [{ FAKE_FFMPEG_AUDIO: 'none' }, /couldn’t read any sound/],
      [{ FAKE_FFMPEG_AUDIO: 'video' }, /That’s a video/],
      [{ FAKE_FFMPEG_AUDIO_MS: String(10 * 60_000 + 1) }, /too long \(at most 10 minutes\)/]
    ] as const) {
      const h2 = await convertHarness('audio-refuse-probe', env)
      try {
        await expect(h2.convert.addAudio(await pick('x.mp3', MP3))).rejects.toThrow(why)
        expect(h2.h.db.assets.list().some((x) => x.media === 'audio')).toBe(false)
      } finally {
        await h2.h.close()
      }
    }
    expect(c.h.db.assets.list().some((x) => x.media === 'audio')).toBe(false)
  })

  it('a clip with an audio track, muted, louder: new assets with lineage; the original untouched', async () => {
    c = await convertHarness('audio-convert')
    const v = await clip(c)
    const before = await readFile(v.path)
    const track = await c.convert.addAudio(
      await pick(
        'beat.wav',
        Buffer.concat([
          Buffer.from('RIFF'),
          Buffer.alloc(4),
          Buffer.from('WAVEfmt '),
          Buffer.alloc(64)
        ])
      )
    )
    const withTrack = await c.convert.convert({
      inputs: [v.id],
      steps: [{ op: 'audio', assetId: track.id, fadeOutMs: 500 }],
      output: { format: 'webm-vp9', plays: 1 }
    })
    expect(withTrack.state).toBe('done')
    expect(c.h.db.assets.get(withTrack.assetId!)).toMatchObject({
      media: 'video',
      lineage: { kind: 'convert', parentId: v.id, inputIds: [v.id, track.id] }
    })
    for (const steps of [[{ op: 'mute' }], [{ op: 'volume', db: 6 }]]) {
      const j = await c.convert.convert({
        inputs: [v.id],
        steps,
        output: { format: 'mp4', plays: 1 }
      })
      expect(j.state).toBe('done')
    }
    expect(await readFile(v.path)).toEqual(before)
    // A dropped sound says so on the job.
    const fast = await c.convert.start({
      inputs: [v.id],
      steps: [{ op: 'speed', factor: 2 }],
      output: { format: 'mp4', plays: 1 }
    })
    expect(fast.note).toMatch(/The clip’s sound is dropped: a speed change/)
    expect(
      await c.convert.soundNote({
        inputs: [v.id],
        steps: [{ op: 'reverse' }],
        output: { format: 'mp4', plays: 1 }
      })
    ).toMatch(/reverse/)
    // An audio file is only ever a video's sound; a gone one is refused.
    await expect(
      c.convert.start({ inputs: [track.id], steps: [], output: { format: 'mp4', plays: 1 } })
    ).rejects.toThrow(/only be a video’s sound/)
    await expect(
      c.convert.start({
        inputs: [v.id],
        steps: [{ op: 'audio', assetId: c.still1.id }],
        output: { format: 'mp4', plays: 1 }
      })
    ).rejects.toThrow(/isn’t there any more/)
  })

  it('no AAC: MP4 with sound refused with why (mute still works); no Opus: WebM the same', async () => {
    c = await convertHarness('audio-no-aac')
    const v = await clip(c)
    // This build's facts (from its -encoders) without one of the sound encoders.
    const real = c.ffmpeg.status.bind(c.ffmpeg)
    const without = (k: 'aac' | 'opus') => () => ({
      ...real(),
      encoders: { ...real().encoders!, [k]: false }
    })
    const run = (format: string, steps: unknown[] = []) =>
      c!.convert.convert({ inputs: [v.id], steps, output: { format, plays: 1 } })
    c.ffmpeg.status = without('aac')
    await expect(run('mp4')).rejects.toThrow(/AAC encoder \(aac\).*mute the sound, or pick WebM/)
    expect((await run('mp4', [{ op: 'mute' }])).state).toBe('done')
    expect((await run('webm-vp9')).state).toBe('done')
    c.ffmpeg.status = without('opus')
    await expect(run('webm-vp9')).rejects.toThrow(/Opus encoder \(libopus\)/)
    expect((await run('webm-av1', [{ op: 'mute' }])).state).toBe('done')
    expect((await run('mp4')).state).toBe('done')
  })

  it('out of All (even with uploads shown there), under Uploads', async () => {
    c = await convertHarness('audio-gallery')
    const a = await c.convert.addAudio(await pick('x.mp3', MP3))
    const q = (filters: Record<string, unknown>) =>
      runQuery(
        {
          assets: c!.h.db.assets.list(),
          sessions: new Map(),
          projects: new Map(),
          collections: [],
          fileState: () => 'ok'
        },
        { filters }
      ).cards.map((x) => x.id)
    expect(q({})).not.toContain(a.id)
    expect(q({ includeUploads: true })).not.toContain(a.id)
    expect(q({ origins: ['upload'] })).toContain(a.id)
    expect(q({ origins: ['upload'], media: ['audio'] })).toEqual([a.id])
  })

  it('the phone can’t convert or add audio files', () => {
    for (const name of Object.keys(RPC)) expect(name).not.toMatch(/convert|addAudio/i)
  })
})
