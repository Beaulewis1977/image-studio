// Phase 7b: the toolkit's argument lists checked against a REAL ffmpeg, only
// when STUDIO_FFMPEG points at one on this PC (local; CI skips it, nothing is
// ever downloaded). Each output's size and length are compared with what
// planOf promised. ffprobe: STUDIO_FFPROBE, or the one next to ffmpeg.

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { captionText, checkRecipe } from '../src/shared/recipe'
import {
  buildArgs,
  captionJob,
  FRAME_PATTERN,
  looksLike,
  sniffInput,
  type InputFile
} from '../src/main/media/recipe-args'
import { encodePng } from '../src/main/fixtures/png'
import { sampleGif } from '../src/main/fixtures/gif'
import { animInfo } from '../src/main/media/anim-info'
import { planOf, previewRecipe } from '../src/shared/recipe-plan'
import { parseVideoInfo, videoInfoArgs } from '../src/main/media/video-info'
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
function run(recipe: unknown, inputs: Input[], ext: string, pattern = false) {
  const r = checkRecipe(recipe)
  const out = pattern
    ? join(dir, `frames-${++n}`, `${FRAME_PATTERN}.${ext}`)
    : join(dir, `out-${++n}.${ext}`)
  if (pattern) mkdirSync(join(dir, `frames-${n}`))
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

function probe(p: string): { width: number; height: number; durationMs: number; frames: number } {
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
  ) as {
    streams: { width: number; height: number; nb_read_frames?: string }[]
    format: { duration?: string }
  }
  return {
    width: j.streams[0].width,
    height: j.streams[0].height,
    durationMs: Math.round(Number(j.format.duration ?? 0) * 1000),
    frames: Number(j.streams[0].nb_read_frames ?? 0)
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

  it('motion smoothing: size, length and frame count are the plan’s (a short clip: it is slow)', () => {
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
    expect(probe(out)).toEqual({
      width: plan.width,
      height: plan.height,
      durationMs: plan.durationMs,
      frames: plan.frames
    })
  })

  it('a video’s facts read with ffmpeg (the app keeps no ffprobe) match ffprobe’s', () => {
    for (const [format, ext, demuxer] of [
      ['mp4', 'mp4', 'mov'],
      ['webm-vp9', 'webm', 'matroska']
    ] as const) {
      const { out } = run({ inputs: ['a'], steps: [], output: { format, plays: 2 } }, [gif()], ext)
      const r = spawnSync(FF, videoInfoArgs(out, demuxer), { encoding: 'utf8' })
      expect(r.status).toBe(0)
      const info = parseVideoInfo(r.stdout, r.stderr)!
      const p = probe(out)
      expect(info, format).toMatchObject({ width: p.width, height: p.height, frames: p.frames })
      expect(Math.abs(info.durationMs - p.durationMs), format).toBeLessThanOrEqual(40)
      expect(info.fps).toBe(30)
    }
  })

  // GPT-Image GIFs have 2–16 frames of 200 ms: a 3-frame, 600 ms one came out
  // 5 frames / 250 ms (motion) and 750 ms (blend) before the last frame was
  // held (real-data check of PR #20).
  it('smoothing a short GIF (2–16 frames) keeps its length, at the new rate', () => {
    for (const frames of [2, 3, 9, 16]) {
      const p = join(dir, `short-${frames}.gif`)
      if (!existsSync(p)) writeFileSync(p, sampleGif(`short${frames}`, frames, 200, 48))
      for (const mode of ['motion', 'blend'] as const) {
        const { out, plan } = run(
          {
            inputs: ['a'],
            steps: [{ op: 'interpolate', fps: 20, mode }],
            output: { format: 'gif', plays: 0 }
          },
          [{ path: p, width: 48, height: 48, durationMs: frames * 200, fps: 5 }],
          'gif'
        )
        expect(plan).toMatchObject({ durationMs: frames * 200, frames: frames * 4 })
        expect(probe(out), `${frames} frames, ${mode}`).toEqual({
          width: 48,
          height: 48,
          durationMs: frames * 200,
          frames: frames * 4
        })
      }
    }
  })

  const wide = (): Input => {
    const p = join(dir, 'wide.png')
    if (!existsSync(p))
      writeFileSync(
        p,
        encodePng(160, 90, (x) => [x, 128, 255 - x, 255])
      )
    return { path: p, width: 160, height: 90, moving: false }
  }

  it('stills: every still format, from a still and from a frame of an animation', () => {
    for (const format of ['png', 'jpeg', 'webp-still', 'avif'] as const) {
      const ext = format === 'webp-still' ? 'webp' : format === 'jpeg' ? 'jpg' : format
      const a = run(
        {
          inputs: ['a'],
          steps: [
            { op: 'crop', aspect: '1:1' },
            { op: 'rotate', deg: 90 },
            { op: 'look', saturation: 0.5, contrast: 1.2 }
          ],
          output: { format, plays: 1 }
        },
        [wide()],
        ext
      )
      expect(looksLike(format, readFileSync(a.out)), format).toBe(true)
      expect(probe(a.out), format).toMatchObject({ width: 90, height: 90 })
      const b = run(
        {
          inputs: ['a'],
          steps: [{ op: 'scale', width: 48 }],
          output: { format, plays: 1, pick: { mode: 'at', atMs: 1000 } }
        },
        [gif()],
        ext
      )
      expect(looksLike(format, readFileSync(b.out)), `${format} from a frame`).toBe(true)
      expect(probe(b.out)).toMatchObject({ width: 48, height: 48 })
    }
  })

  it('APNG: an animation, its frames and loop', () => {
    const a = run(
      {
        inputs: ['a'],
        steps: [{ op: 'fps', fps: 10 }],
        output: { format: 'apng', plays: 3, compression: 6 }
      },
      [gif()],
      'png'
    )
    expect(looksLike('apng', readFileSync(a.out))).toBe(true)
    expect(animInfo(readFileSync(a.out))).toMatchObject({ frames: 24, durationMs: 2400 })
  })

  it('extract frames and a contact sheet', () => {
    const f = run(
      {
        inputs: ['a'],
        steps: [],
        output: { format: 'jpeg', plays: 1, pick: { mode: 'frames', count: 6 } }
      },
      [gif()],
      'jpg',
      true
    )
    const got = readdirSync(join(f.out, '..')).sort()
    expect(got).toEqual([
      'frame_001.jpg',
      'frame_002.jpg',
      'frame_003.jpg',
      'frame_004.jpg',
      'frame_005.jpg',
      'frame_006.jpg'
    ])
    expect(f.plan.files).toBe(6)
    const s = run(
      {
        inputs: ['a'],
        steps: [],
        output: { format: 'png', plays: 1, pick: { mode: 'sheet', cols: 4, rows: 3 } }
      },
      [gif()],
      'png'
    )
    expect(probe(s.out)).toMatchObject({ width: s.plan.width, height: s.plan.height })
    expect(s.plan).toMatchObject({ width: 256, height: 192 })
  })

  it('GIF colours and dithering, WebP compression', () => {
    for (const dither of ['none', 'floyd_steinberg', 'sierra2_4a', 'bayer']) {
      const a = run(
        { inputs: ['a'], steps: [], output: { format: 'gif', plays: 0, colors: 16, dither } },
        [gif()],
        'gif'
      )
      expect(animInfo(readFileSync(a.out))?.frames, dither).toBe(24)
    }
    const w = run(
      {
        inputs: ['a'],
        steps: [],
        output: { format: 'webp', plays: 0, compression: 0, quality: 50 }
      },
      [gif()],
      'webp'
    )
    expect(animInfo(readFileSync(w.out))).toMatchObject({ frames: 24 })
  })
})

describe.skipIf(!has)('overlays and combining with a real ffmpeg', () => {
  const clip = (name: string, frames: number): Input => {
    const p = join(dir, `${name}.gif`)
    if (!existsSync(p)) writeFileSync(p, sampleGif(name, frames, 100, 64))
    return { path: p, width: 64, height: 64, durationMs: frames * 100 }
  }
  const png = (name: string, w: number, h: number): Input => {
    const p = join(dir, `${name}.png`)
    if (!existsSync(p))
      writeFileSync(
        p,
        encodePng(w, h, (x, y) => [x * 3, y * 3, 128, 200])
      )
    return { path: p, width: w, height: h, moving: false }
  }

  // The app draws a caption itself (its window: wrapped, fitted, emoji
  // included) and ffmpeg only lays the picture over every frame.
  it('a caption picture laid over every frame, in each place, the clip’s length kept', () => {
    const text = captionText('Sale: 50% off "today" it’s %{pts}\nline two 👋')
    for (const [position, box] of [
      ['bottom', false],
      ['top-left', true],
      ['center', true]
    ] as const) {
      const r = checkRecipe({
        inputs: ['a'],
        steps: [{ op: 'caption', text, position, box, sizePct: 12 }],
        output: { format: 'gif', plays: 0 }
      })
      const a = clip('cap', 10)
      const pic = png('caption-pic', 40, 12)
      const out = join(dir, `cap-${position}.gif`)
      const b = buildArgs(r, {
        inputs: [{ ...a, demuxer: sniffInput(readFileSync(a.path))!.demuxer }],
        outPath: out,
        caption: { ...pic, demuxer: 'png_pipe' }
      })
      expect(captionJob(r.steps[0] as never, b.plan)).toMatchObject({ text, frameWidth: 64 })
      execFileSync(
        FF,
        b.args.filter((x) => x !== '-progress' && x !== 'pipe:1'),
        { cwd: dir, stdio: 'pipe' }
      )
      expect(probe(out), position).toEqual({
        width: b.plan.width,
        height: b.plan.height,
        durationMs: 1000,
        frames: 10
      })
    }
  })

  it('a watermark, faded, in each corner', () => {
    for (const position of ['top-left', 'bottom-right', 'center'] as const) {
      const r = checkRecipe({
        inputs: ['a'],
        steps: [{ op: 'watermark', assetId: 'logo', position, widthPct: 30, opacity: 0.6 }],
        output: { format: 'gif', plays: 0 }
      })
      const a = clip('wm', 10)
      const mark = png('logo', 40, 20)
      const out = join(dir, `wm-${position}.gif`)
      const b = buildArgs(r, {
        inputs: [{ ...a, demuxer: sniffInput(readFileSync(a.path))!.demuxer }],
        outPath: out,
        watermark: { ...mark, demuxer: sniffInput(readFileSync(mark.path))!.demuxer }
      })
      execFileSync(
        FF,
        b.args.filter((x) => x !== '-progress' && x !== 'pipe:1'),
        {
          cwd: dir,
          stdio: 'pipe'
        }
      )
      expect(probe(out)).toMatchObject({ width: 64, height: 64 })
      expect(animInfo(readFileSync(out))?.frames).toBe(10)
    }
  })

  it('join: one after the other, to the first one’s size', () => {
    const { out, plan } = run(
      { kind: 'join', inputs: ['a', 'b'], steps: [], output: { format: 'webm-vp9', plays: 1 } },
      [clip('j1', 10), clip('j2', 5)],
      'webm'
    )
    const p = probe(out)
    expect({ w: p.width, h: p.height }).toEqual({ w: plan.width, h: plan.height })
    expect(Math.abs(p.durationMs - 1500)).toBeLessThanOrEqual(60)
  })

  it('side by side, one above the other, and a grid', () => {
    const row = run(
      { kind: 'stack', inputs: ['a', 'b'], steps: [], output: { format: 'gif', plays: 0 } },
      [clip('s1', 10), clip('s2', 6)],
      'gif'
    )
    expect(probe(row.out)).toMatchObject({ width: 128, height: 64 })
    // It ends with the shortest.
    expect(animInfo(readFileSync(row.out))?.durationMs).toBe(600)
    const col = run(
      {
        kind: 'stack',
        layout: 'column',
        inputs: ['a', 'b'],
        steps: [],
        output: { format: 'png', plays: 1 }
      },
      [png('c1', 80, 40), png('c2', 40, 40)],
      'png'
    )
    expect(probe(col.out)).toMatchObject({ width: col.plan.width, height: col.plan.height })
    const grid = run(
      {
        kind: 'stack',
        layout: 'grid',
        inputs: ['a', 'b', 'c'],
        steps: [],
        output: { format: 'png', plays: 1 }
      },
      [png('g1', 60, 40), png('g2', 60, 40), png('g3', 30, 40)],
      'png'
    )
    expect(probe(grid.out)).toMatchObject({ width: 120, height: 80 })
  })

  it('a slideshow with cross-fades: the length planOf says', () => {
    const { out, plan } = run(
      {
        inputs: ['a', 'b', 'c'],
        frameMs: 1000,
        crossfadeMs: 400,
        steps: [],
        output: { format: 'webm-vp9', plays: 1 }
      },
      [png('p1', 64, 48), png('p2', 64, 48), png('p3', 64, 48)],
      'webm'
    )
    expect(plan.durationMs).toBe(2200)
    expect(Math.abs(probe(out).durationMs - 2200)).toBeLessThanOrEqual(60)
    const gif = run(
      {
        inputs: ['a', 'b'],
        frameMs: 500,
        crossfadeMs: 200,
        steps: [],
        output: { format: 'gif', plays: 0 }
      },
      [png('p1', 64, 48), png('p2', 64, 48)],
      'gif'
    )
    expect(Math.abs((animInfo(readFileSync(gif.out))?.durationMs ?? 0) - 800)).toBeLessThanOrEqual(
      40
    )
  })
})

describe.skipIf(!has)('a preview with a real ffmpeg', () => {
  it('stops at 3 s, small and slow', () => {
    const p = join(dir, 'long.gif')
    writeFileSync(p, sampleGif('long', 60, 100, 64))
    const src = { path: p, width: 64, height: 64, durationMs: 6000, fps: 10 }
    const r = checkRecipe({ inputs: ['a'], steps: [], output: { format: 'gif', plays: 0 } })
    const pr = previewRecipe(r, planOf(r, [{ ...src, moving: true }]))
    const out = join(dir, 'preview.gif')
    const b = buildArgs(checkRecipe(pr.recipe), {
      inputs: [{ ...src, demuxer: 'gif' }],
      outPath: out,
      limitMs: pr.limitMs
    })
    execFileSync(
      FF,
      b.args.filter((x) => x !== '-progress' && x !== 'pipe:1'),
      { stdio: 'pipe' }
    )
    expect(animInfo(readFileSync(out))?.durationMs).toBe(3000)
  })
})
