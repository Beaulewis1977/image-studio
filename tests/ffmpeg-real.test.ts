// Phase 7 (review fix): the argument lists checked against a REAL ffmpeg,
// only when STUDIO_FFMPEG points at one on this PC (local; CI skips it,
// and nothing is ever downloaded). The fake ffmpeg can't catch timing
// mistakes: frames from stills once came out 2 frames / 400 ms instead of
// 3 / 600 ms, and a trimmed video ignored its repeat count.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkRecipe } from '../src/shared/recipe'
import { buildArgs, sniffInput, type InputFile } from '../src/main/media/recipe-args'
import { encodePng } from '../src/main/fixtures/png'
import { encodeGif, sampleGif } from '../src/main/fixtures/gif'
import { animInfo } from '../src/main/media/anim-info'
import { makeTemp, removeTemp } from './helpers'

const FF = process.env.STUDIO_FFMPEG ?? ''
const has = !!FF && existsSync(FF)
// The app keeps only ffmpeg.exe: STUDIO_FFPROBE can point at an ffprobe elsewhere.
const PROBE = process.env.STUDIO_FFPROBE ?? FF.replace(/ffmpeg\.exe$/i, 'ffprobe.exe')
let dir = ''

beforeAll(async () => {
  dir = await makeTemp('ffmpeg-real')
})
afterAll(async () => {
  await removeTemp(dir)
})

/** An input as the app gives it, before its demuxer is read from its bytes. */
type Input = Omit<InputFile, 'demuxer'>

function stills(n: number): Input[] {
  return Array.from({ length: n }, (_, i) => {
    const p = join(dir, `still-${i}.png`)
    writeFileSync(
      p,
      encodePng(64, 48, () => [(i * 80) % 256, 255 - ((i * 50) % 256), (i * 30) % 256, 255])
    )
    return { path: p, width: 64, height: 48 }
  })
}

function run(recipe: unknown, inputs: Input[], name: string): { out: string; expectedMs: number } {
  const r = checkRecipe(recipe)
  const out = join(dir, name)
  // Each input read as what its bytes are (as the app does), with the real ffmpeg.
  const withDemuxer: InputFile[] = inputs.map((f) => ({
    ...f,
    demuxer: sniffInput(readFileSync(f.path))!.demuxer
  }))
  const b = buildArgs(r, { inputs: withDemuxer, outPath: out })
  execFileSync(
    FF,
    b.args.filter((a) => a !== '-progress' && a !== 'pipe:1')
  )
  return { out, expectedMs: b.expectedMs }
}

const duration = (p: string): number =>
  Math.round(
    Number(
      execFileSync(PROBE, [
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'csv=p=0',
        p
      ]).toString()
    ) * 1000
  )

describe.skipIf(!has)('with a real ffmpeg (STUDIO_FFMPEG)', () => {
  it('stills → GIF: every frame, each its full length', () => {
    const three = stills(3)
    const a = run(
      { inputs: ['a', 'b', 'c'], frameMs: 200, steps: [], output: { format: 'gif', plays: 0 } },
      three,
      'f200.gif'
    )
    expect(animInfo(readFileSync(a.out))).toMatchObject({
      frames: 3,
      durationMs: 600,
      delaysMs: [200, 200, 200]
    })
    const b = run(
      { inputs: ['a', 'b', 'c'], frameMs: 300, steps: [], output: { format: 'gif', plays: 0 } },
      three,
      'f300.gif'
    )
    expect(animInfo(readFileSync(b.out))).toMatchObject({ frames: 3, durationMs: 900 })
    const c = run(
      {
        inputs: ['a', 'b', 'c'],
        frameMs: 200,
        steps: [{ op: 'fps', fps: 10 }],
        output: { format: 'gif', plays: 0 }
      },
      three,
      'f-fps10.gif'
    )
    expect(animInfo(readFileSync(c.out))?.durationMs).toBe(600)
  })

  it('stills → WebP and video: the full length (and repeated)', () => {
    const three = stills(3)
    const w = run(
      { inputs: ['a', 'b', 'c'], frameMs: 200, steps: [], output: { format: 'webp', plays: 0 } },
      three,
      'f.webp'
    )
    expect(animInfo(readFileSync(w.out))).toMatchObject({ frames: 3, durationMs: 600 })
    const v = run(
      {
        inputs: ['a', 'b', 'c'],
        frameMs: 200,
        steps: [],
        output: { format: 'webm-vp9', plays: 2 }
      },
      three,
      'f.webm'
    )
    expect(v.expectedMs).toBe(1200)
    expect(Math.abs(duration(v.out) - 1200)).toBeLessThanOrEqual(40)
  })

  it('a trimmed clip repeats the trimmed part', () => {
    const g = join(dir, 'clip.gif')
    writeFileSync(g, sampleGif('clip', 15, 200))
    const clip = [{ path: g, width: 32, height: 32, durationMs: 3000 }]
    const v = run(
      {
        inputs: ['a'],
        steps: [{ op: 'trim', startMs: 0, endMs: 1000 }],
        output: { format: 'webm-vp9', plays: 3 }
      },
      clip,
      'trim3.webm'
    )
    expect(v.expectedMs).toBe(3000)
    expect(Math.abs(duration(v.out) - 3000)).toBeLessThanOrEqual(40)
    const gif = run(
      { inputs: ['a'], steps: [], output: { format: 'gif', plays: 0 } },
      clip,
      'same.gif'
    )
    expect(animInfo(readFileSync(gif.out))).toMatchObject({ frames: 15, durationMs: 3000 })
  })

  it('the shortest frames (20 ms, the minimum) keep their timing with Keep (review 3 of PR #14)', () => {
    const three = stills(3)
    const g = run(
      { inputs: ['a', 'b', 'c'], frameMs: 20, steps: [], output: { format: 'gif', plays: 0 } },
      three,
      'f20.gif'
    )
    expect(animInfo(readFileSync(g.out))).toMatchObject({
      frames: 3,
      durationMs: 60,
      delaysMs: [20, 20, 20]
    })
    const w = run(
      { inputs: ['a', 'b', 'c'], frameMs: 20, steps: [], output: { format: 'webp', plays: 0 } },
      three,
      'f20.webp'
    )
    expect(animInfo(readFileSync(w.out))).toMatchObject({ frames: 3, durationMs: 60 })
    // And odd lengths: 70 ms and 330 ms.
    for (const ms of [70, 330]) {
      const x = run(
        { inputs: ['a', 'b', 'c'], frameMs: ms, steps: [], output: { format: 'gif', plays: 0 } },
        three,
        `f${ms}.gif`
      )
      expect(animInfo(readFileSync(x.out)), `${ms} ms`).toMatchObject({
        frames: 3,
        durationMs: 3 * ms
      })
      const y = run(
        { inputs: ['a', 'b', 'c'], frameMs: ms, steps: [], output: { format: 'webp', plays: 0 } },
        three,
        `f${ms}.webp`
      )
      expect(animInfo(readFileSync(y.out)), `${ms} ms webp`).toMatchObject({
        frames: 3,
        durationMs: 3 * ms
      })
    }
  })

  it('a one-frame GIF among the stills (its demuxer has no -framerate)', () => {
    const [png] = stills(1)
    const gif = join(dir, 'one-frame.gif')
    writeFileSync(
      gif,
      encodeGif({
        width: 8,
        height: 8,
        frames: 1,
        delayMs: 0,
        loop: null,
        palette: [[0, 0, 0]],
        pixel: () => 0
      })
    )
    const a = run(
      { inputs: ['a', 'b'], frameMs: 200, steps: [], output: { format: 'gif', plays: 0 } },
      [png, { path: gif, width: 8, height: 8 }],
      'mixed.gif'
    )
    expect(animInfo(readFileSync(a.out))).toMatchObject({ frames: 2, durationMs: 400 })
  })

  it('60 stills (the most a recipe allows) run', () => {
    const many = stills(60)
    const a = run(
      {
        inputs: many.map((_, i) => `s-${i}`),
        frameMs: 50,
        steps: [],
        output: { format: 'gif', plays: 0 }
      },
      many,
      'sixty.gif'
    )
    expect(animInfo(readFileSync(a.out))?.frames).toBe(60)
  })
})
