// Phase 9b, PR B: sound in conversions checked against a REAL ffmpeg, only
// when STUDIO_FFMPEG points at one on this PC (local; CI skips it, nothing is
// ever downloaded). The test makes its own short clip and tones (a test
// pattern and a sine wave), never anything of yours; the app's argument lists
// run on them and ffprobe says what came out (sound or not, its codec and
// length). ffprobe: STUDIO_FFPROBE, or the one next to ffmpeg.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkRecipe } from '../src/shared/recipe'
import { buildArgs, type InputFile } from '../src/main/media/recipe-args'
import { audioInfoArgs, parseAudioInfo, sniffAudio } from '../src/main/media/audio-file'
import { parseVideoInfo, videoInfoArgs } from '../src/main/media/video-info'
import { makeTemp, removeTemp } from './helpers'

const FF = process.env.STUDIO_FFMPEG ?? ''
const PROBE = process.env.STUDIO_FFPROBE ?? FF.replace(/ffmpeg\.exe$/i, 'ffprobe.exe')
const has = !!FF && existsSync(FF) && existsSync(PROBE)
let dir = ''
/** The test's own 3 s clip (320 × 240, 24 fps) with a 440 Hz tone. */
let clip: InputFile

const ff = (args: string[]): string =>
  execFileSync(FF, ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], {
    cwd: dir,
    stdio: 'pipe'
  }).toString()

/** The tones: 2 s of 660 Hz in each format "Add audio file…" takes. */
const TONES: Record<string, string[]> = {
  'tone.wav': ['-c:a', 'pcm_s16le'],
  'tone.mp3': ['-c:a', 'libmp3lame'],
  'tone.flac': ['-c:a', 'flac'],
  'tone.opus': ['-c:a', 'libopus'],
  'tone.ogg': ['-c:a', 'libvorbis'],
  'tone.m4a': ['-c:a', 'aac'],
  'tone.aac': ['-c:a', 'aac', '-f', 'adts']
}

beforeAll(async () => {
  if (!has) return
  dir = await makeTemp('ffmpeg-real-audio')
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc=size=320x240:rate=24:duration=3',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=3',
    '-c:v',
    'h264_mf',
    '-b:v',
    '1M',
    '-c:a',
    'aac',
    '-pix_fmt',
    'yuv420p',
    join(dir, 'clip.mp4')
  ])
  const read = facts(videoInfoArgs(join(dir, 'clip.mp4'), 'mov'))
  const info = parseVideoInfo(read.stdout, read.stderr)
  clip = {
    path: join(dir, 'clip.mp4'),
    demuxer: 'mov',
    width: 320,
    height: 240,
    durationMs: info?.durationMs || 3000,
    fps: 24,
    moving: true,
    audio: !!info?.audio
  }
  for (const [name, codec] of Object.entries(TONES))
    ff(['-f', 'lavfi', '-i', 'sine=frequency=660:duration=2', ...codec, join(dir, name)])
}, 120_000)

afterAll(async () => {
  await removeTemp(dir)
})

/** A read that must succeed: what ffmpeg printed (a file's facts are on stderr). */
function facts(args: string[]): { stdout: string; stderr: string } {
  const r = spawnSync(FF, args, { cwd: dir })
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr?.toString()}`)
  return { stdout: r.stdout.toString(), stderr: r.stderr.toString() }
}

interface Streams {
  video?: { codec: string; ms: number }
  audio?: { codec: string; ms: number }
}

function probe(p: string): Streams {
  const j = JSON.parse(
    execFileSync(PROBE, [
      '-v',
      'error',
      '-show_entries',
      'stream=codec_type,codec_name,duration:format=duration',
      '-of',
      'json',
      p
    ]).toString()
  ) as {
    streams: { codec_type: string; codec_name: string; duration?: string }[]
    format: { duration?: string }
  }
  const out: Streams = {}
  for (const s of j.streams) {
    const ms = Math.round(Number(s.duration ?? j.format.duration ?? 0) * 1000)
    if (s.codec_type === 'video' || s.codec_type === 'audio')
      out[s.codec_type] = { codec: s.codec_name, ms }
  }
  return out
}

let n = 0
function convert(recipe: unknown, ext: 'mp4' | 'webm', track?: string): Streams {
  const r = checkRecipe(recipe)
  const out = join(dir, `out-${++n}.${ext}`)
  const t = track ? join(dir, track) : undefined
  const b = buildArgs(r, {
    inputs: [clip],
    outPath: out,
    ...(t ? { audioTrack: { path: t, demuxer: sniffAudio(readFileSync(t))!.demuxer } } : {})
  })
  execFileSync(
    FF,
    b.args.filter((a) => a !== '-progress' && a !== 'pipe:1'),
    { cwd: dir, stdio: 'pipe' }
  )
  return probe(out)
}

/** A sound's length matches the picture's (AAC adds a few ms of priming). */
const lines = (s: Streams, ms: number): void => {
  expect(Math.abs(s.video!.ms - ms)).toBeLessThan(120)
  expect(Math.abs(s.audio!.ms - ms)).toBeLessThan(120)
}

describe.skipIf(!has)('sound with the real ffmpeg', () => {
  it('the test clip has sound (as Omni’s clips do)', () => {
    expect(clip.audio).toBe(true)
    expect(probe(clip.path).audio?.codec).toBe('aac')
  })

  it('reads every audio format by its bytes, with its length; none is a video', () => {
    for (const name of Object.keys(TONES)) {
      const p = join(dir, name)
      const sniffed = sniffAudio(readFileSync(p))
      expect(sniffed, name).not.toBeNull()
      const r = facts(audioInfoArgs(p, sniffed!.demuxer))
      const info = parseAudioInfo(r.stdout, r.stderr)
      expect(info, name).not.toBeNull()
      expect(info!.video, name).toBe(false)
      expect(Math.abs(info!.durationMs - 2000), name).toBeLessThan(150)
    }
  })

  it('MP4 and WebM keep the clip’s sound through trim and fade (aac / opus), cut with the picture', () => {
    const steps = [
      { op: 'trim', startMs: 500, endMs: 2500 },
      { op: 'fade', inMs: 300, outMs: 300 }
    ]
    const mp4 = convert({ inputs: ['c'], steps, output: { format: 'mp4', plays: 1 } }, 'mp4')
    expect(mp4.audio?.codec).toBe('aac')
    lines(mp4, 2000)
    const webm = convert({ inputs: ['c'], steps, output: { format: 'webm-vp9', plays: 1 } }, 'webm')
    expect(webm.audio?.codec).toBe('opus')
    lines(webm, 2000)
  })

  it('mute and speed: no sound; volume: sound', () => {
    expect(
      convert(
        { inputs: ['c'], steps: [{ op: 'mute' }], output: { format: 'mp4', plays: 1 } },
        'mp4'
      ).audio
    ).toBeUndefined()
    const fast = convert(
      {
        inputs: ['c'],
        steps: [{ op: 'speed', factor: 2 }],
        output: { format: 'webm-vp9', plays: 1 }
      },
      'webm'
    )
    expect(fast.audio).toBeUndefined()
    expect(fast.video).toBeDefined()
    const louder = convert(
      { inputs: ['c'], steps: [{ op: 'volume', db: 6 }], output: { format: 'mp4', plays: 1 } },
      'mp4'
    )
    expect(louder.audio?.codec).toBe('aac')
  })

  it('an audio track from each format: padded to the clip (2 s → 3 s), or cut (from its start)', () => {
    for (const name of Object.keys(TONES)) {
      const s = convert(
        {
          inputs: ['c'],
          steps: [{ op: 'audio', assetId: 'a-1', fadeInMs: 200, fadeOutMs: 500, db: -3 }],
          output: { format: 'mp4', plays: 1 }
        },
        'mp4',
        name
      )
      expect(s.audio?.codec, name).toBe('aac')
      lines(s, clip.durationMs!)
    }
    const cut = convert(
      {
        inputs: ['c'],
        steps: [
          { op: 'audio', assetId: 'a-1', startMs: 500 },
          { op: 'trim', startMs: 0, endMs: 1000 }
        ],
        output: { format: 'webm-vp9', plays: 1 }
      },
      'webm',
      'tone.mp3'
    )
    expect(cut.audio?.codec).toBe('opus')
    lines(cut, 1000)
  })
  it('trim keeps sound and picture together when the sound starts after the first frame', () => {
    // A clip whose sound starts 0.5 s in (a tone from 0.5 s), trimmed from 0.2 s:
    // its sound must start 0.3 s into the result, not at once.
    ff([
      '-f',
      'lavfi',
      '-i',
      'testsrc=size=320x240:rate=24:duration=3',
      '-itsoffset',
      '0.5',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2.5',
      '-c:v',
      'h264_mf',
      '-b:v',
      '1M',
      '-c:a',
      'aac',
      '-pix_fmt',
      'yuv420p',
      join(dir, 'late.mp4')
    ])
    const late: InputFile = { ...clip, path: join(dir, 'late.mp4') }
    for (const [format, ext] of [
      ['mp4', 'mp4'],
      ['webm-vp9', 'webm']
    ] as const) {
      const r = checkRecipe({
        inputs: ['c'],
        steps: [{ op: 'trim', startMs: 200, endMs: 2200 }],
        output: { format, plays: 1 }
      })
      const out = join(dir, `late-${ext}.${ext}`)
      const b = buildArgs(r, { inputs: [late], outPath: out })
      execFileSync(
        FF,
        b.args.filter((a) => a !== '-progress' && a !== 'pipe:1'),
        { cwd: dir, stdio: 'pipe' }
      )
      // Where the sound starts in the result (silence before it filled in from 0).
      const heard = spawnSync(
        FF,
        [
          '-nostdin',
          '-hide_banner',
          '-i',
          out,
          '-map',
          '0:a',
          '-af',
          'aresample=async=1:first_pts=0,silencedetect=n=-40dB:d=0.1',
          '-f',
          'null',
          '-'
        ],
        { cwd: dir }
      ).stderr.toString()
      const startsAt = Number(/silence_end: ([\d.]+)/.exec(heard)?.[1] ?? 0)
      expect(Math.abs(startsAt - 0.3), `${format}: sound starts at ${startsAt}s`).toBeLessThan(0.06)
    }
  })
})
