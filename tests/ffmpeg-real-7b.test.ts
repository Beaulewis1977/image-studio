// Phase 7b: the toolkit's argument lists checked against a REAL ffmpeg, only
// when STUDIO_FFMPEG points at one on this PC (local; CI skips it, nothing is
// ever downloaded). Each output's size and length are compared with what
// planOf promised. ffprobe: STUDIO_FFPROBE, or the one next to ffmpeg.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkRecipe } from '../src/shared/recipe'
import { buildArgs, sniffInput, type InputFile } from '../src/main/media/recipe-args'
import { sampleGif } from '../src/main/fixtures/gif'
import { makeTemp, removeTemp } from './helpers'

const FF = process.env.STUDIO_FFMPEG ?? ''
const PROBE = process.env.STUDIO_FFPROBE ?? FF.replace(/ffmpeg\.exe$/i, 'ffprobe.exe')
const has = !!FF && existsSync(FF) && existsSync(PROBE)
let dir = ''

beforeAll(async () => {
  dir = await makeTemp('ffmpeg-real-7b')
})
afterAll(async () => {
  await removeTemp(dir)
})

type Input = Omit<InputFile, 'demuxer'>

let n = 0
function run(recipe: unknown, inputs: Input[], ext: string) {
  const r = checkRecipe(recipe)
  const out = join(dir, `out-${++n}.${ext}`)
  const withDemuxer: InputFile[] = inputs.map((f) => ({
    ...f,
    demuxer: sniffInput(readFileSync(f.path))!.demuxer
  }))
  const b = buildArgs(r, { inputs: withDemuxer, outPath: out })
  execFileSync(
    FF,
    b.args.filter((a) => a !== '-progress' && a !== 'pipe:1'),
    { cwd: dir, stdio: 'pipe' }
  )
  return { out, plan: b.plan }
}

function probe(p: string): { width: number; height: number; durationMs: number } {
  const j = JSON.parse(
    execFileSync(PROBE, [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-count_frames',
      '-show_entries',
      'stream=width,height,nb_read_frames:format=duration',
      '-of',
      'json',
      p
    ]).toString()
  ) as { streams: { width: number; height: number }[]; format: { duration?: string } }
  return {
    width: j.streams[0].width,
    height: j.streams[0].height,
    durationMs: Math.round(Number(j.format.duration ?? 0) * 1000)
  }
}

describe.skipIf(!has)('the toolkit with a real ffmpeg (STUDIO_FFMPEG)', () => {
  // 24 frames of 100 ms (2.4 s), 96 × 64.
  const gif = (): Input => {
    const p = join(dir, 'clip.gif')
    if (!existsSync(p)) {
      const b = sampleGif('clip', 24, 100, 64)
      writeFileSync(p, b)
    }
    return { path: p, width: 64, height: 64, durationMs: 2400 }
  }
  it('size and shape: the picture is the size planOf says', () => {
    // (ffprobe can't read animated WebP: GIF and WebM here.)
    const cases: [object[], string][] = [
      [[{ op: 'crop', aspect: '9:16' }], 'gif'],
      [
        [
          { op: 'crop', aspect: '16:9' },
          { op: 'scale', width: 48 }
        ],
        'gif'
      ],
      [
        [
          { op: 'rotate', deg: 90 },
          { op: 'crop', aspect: '4:5' }
        ],
        'gif'
      ],
      [[{ op: 'letterbox', aspect: '16:9', color: '#ff0000' }], 'gif'],
      [[{ op: 'letterbox', aspect: '9:16', color: '#000000' }], 'webm']
    ]
    for (const [steps, ext] of cases) {
      const format = ext === 'webm' ? 'webm-vp9' : ext
      const { out, plan } = run(
        { inputs: ['a'], steps, output: { format, plays: format === 'webm-vp9' ? 1 : 0 } },
        [gif()],
        ext
      )
      const p = probe(out)
      expect({ w: p.width, h: p.height }, JSON.stringify(steps)).toEqual({
        w: plan.width,
        h: plan.height
      })
    }
  })

  it('timing: the length is the one planOf says', () => {
    const cases: object[][] = [
      [{ op: 'trim', startMs: 400, endMs: 1600 }],
      [{ op: 'speed', factor: 2 }],
      [{ op: 'speed', factor: 0.5 }, { op: 'reverse' }],
      [{ op: 'boomerang' }],
      [{ op: 'interpolate', fps: 20, mode: 'blend' }],
      [{ op: 'fade', inMs: 300, outMs: 300 }],
      [
        {
          op: 'look',
          brightness: 0.1,
          contrast: 1.3,
          saturation: 0,
          grayscale: true,
          sharpen: 1,
          blur: 1
        }
      ]
    ]
    for (const steps of cases) {
      const { out, plan } = run(
        { inputs: ['a'], steps, output: { format: 'webm-vp9', plays: 1 } },
        [gif()],
        'webm'
      )
      const p = probe(out)
      expect(Math.abs(p.durationMs - plan.durationMs), JSON.stringify(steps)).toBeLessThanOrEqual(
        60
      )
    }
  })

  it('motion smoothing runs (it is slow, so a short clip)', () => {
    const { out, plan } = run(
      {
        inputs: ['a'],
        steps: [
          { op: 'trim', startMs: 0, endMs: 600 },
          { op: 'interpolate', fps: 20, mode: 'motion' }
        ],
        output: { format: 'gif', plays: 0 }
      },
      [gif()],
      'gif'
    )
    expect(probe(out)).toMatchObject({ width: plan.width, height: plan.height })
  })
})
