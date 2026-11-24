// Size estimates against what the pinned ffmpeg really made (real-data
// checks of PR #20, 2026-11-23): each within about 2×. They were up to 21×
// high (an MP4 said ≈ 586 KB for a 27.7 KB file, a contact sheet ≈ 7.0 MB
// for 335 KB). And an animation → video is planned at the 30 fps it's made at.

import { describe, expect, it } from 'vitest'
import { checkRecipe } from '../src/shared/recipe'
import { estimateBytes, planOf, type PlanInput } from '../src/shared/recipe-plan'

const gif = (w: number, h: number, frames: number, ms: number): PlanInput => ({
  width: w,
  height: h,
  moving: true,
  durationMs: ms,
  fps: (frames * 1000) / ms
})
const video = (w: number, h: number, ms: number, fps: number): PlanInput => ({
  width: w,
  height: h,
  moving: true,
  durationMs: ms,
  fps
})

/** [what, recipe, its input, the real file's bytes] */
const MEASURED: [string, object, PlanInput, number][] = [
  [
    'GIF → MP4, 640 × 640 (check 4)',
    { inputs: ['a'], steps: [{ op: 'crop', aspect: '1:1' }], output: { format: 'mp4', plays: 1 } },
    gif(1024, 640, 3, 600),
    27_700
  ],
  [
    'contact sheet 4 × 3 of that MP4 (check 4)',
    {
      inputs: ['a'],
      steps: [],
      output: { format: 'png', plays: 1, pick: { mode: 'sheet', cols: 4, rows: 3 } }
    },
    video(640, 640, 600, 30),
    343_300
  ],
  // The second re-check (b1f0e09): GIF → MP4 at 1024 × 640 and rotated, and their sheets.
  [
    'GIF → MP4, 1024 × 640 (re-check 2)',
    { inputs: ['a'], steps: [], output: { format: 'mp4', plays: 1 } },
    gif(1024, 640, 3, 600),
    30_956
  ],
  [
    'GIF → MP4 rotated 90° (re-check 2)',
    { inputs: ['a'], steps: [{ op: 'rotate', deg: 90 }], output: { format: 'mp4', plays: 1 } },
    gif(1024, 640, 3, 600),
    32_408
  ],
  [
    'contact sheet 4 × 3 of a 1024 × 640 MP4 (re-check 2)',
    {
      inputs: ['a'],
      steps: [],
      output: { format: 'png', plays: 1, pick: { mode: 'sheet', cols: 4, rows: 3 } }
    },
    video(1024, 640, 600, 30),
    454_174
  ],
  [
    'contact sheet 4 × 3 of a 640 × 1024 MP4 (re-check 2)',
    {
      inputs: ['a'],
      steps: [],
      output: { format: 'png', plays: 1, pick: { mode: 'sheet', cols: 4, rows: 3 } }
    },
    video(640, 1024, 600, 30),
    465_414
  ],
  // Repeated: the file holds every repeat (review of 9778cf1: one play was counted).
  [
    'GIF → MP4 576 × 1024, played twice (first real run)',
    {
      inputs: ['a'],
      steps: [
        // Crop comes before rotate: 1024 × 576, then 576 × 1024.
        { op: 'crop', aspect: '16:9' },
        { op: 'rotate', deg: 90 }
      ],
      output: { format: 'mp4', plays: 2 }
    },
    gif(1024, 640, 3, 600),
    129_095
  ],
  [
    'MP4 join, 1024 × 640, 4.2 s',
    { inputs: ['a'], steps: [], output: { format: 'mp4', plays: 1 } },
    video(1024, 640, 4200, 30),
    472_230
  ],
  [
    'WebM VP9, 480 × 270, 1 s',
    {
      inputs: ['a'],
      steps: [{ op: 'scale', width: 480 }],
      output: { format: 'webm-vp9', plays: 1 }
    },
    video(480, 270, 1000, 30),
    21_011
  ],
  [
    'GIF with a caption, 1024 × 640, 3 frames',
    { inputs: ['a'], steps: [], output: { format: 'gif', plays: 0 } },
    gif(1024, 640, 3, 600),
    212_033
  ],
  [
    'smoothed GIF, 12 frames',
    {
      inputs: ['a'],
      steps: [{ op: 'interpolate', fps: 20, mode: 'motion' }],
      output: { format: 'gif', plays: 0 }
    },
    gif(1024, 640, 3, 600),
    861_017
  ],
  [
    'APNG, 1024 × 640, 3 frames',
    { inputs: ['a'], steps: [], output: { format: 'apng', plays: 0 } },
    gif(1024, 640, 3, 600),
    274_729
  ],
  [
    'poster JPEG 512 × 512',
    {
      inputs: ['a'],
      steps: [],
      output: { format: 'jpeg', plays: 1, quality: 85, pick: { mode: 'at', atMs: 1500 } }
    },
    video(512, 512, 3000, 30),
    8_427
  ],
  [
    'AVIF 1024 × 1024',
    { inputs: ['a'], steps: [], output: { format: 'avif', plays: 1, quality: 60 } },
    { width: 1024, height: 1024, moving: false },
    8_295
  ]
]

describe('size estimates, against real files', () => {
  for (const [what, raw, input, real] of MEASURED)
    it(`${what}: within about 2× of ${real} bytes`, () => {
      const r = checkRecipe(raw)
      const est = estimateBytes(planOf(r, [input]), r.output)
      expect(est / real, `${est} vs ${real}`).toBeLessThanOrEqual(2.2)
      expect(est / real, `${est} vs ${real}`).toBeGreaterThanOrEqual(0.45)
    })
})

describe('a repeated video’s estimate counts every repeat', () => {
  it('MP4 and WebM: 10 plays ≈ 10 × one play; a looping GIF is stored once', () => {
    const one = (format: string, plays: number) => {
      const r = checkRecipe({ inputs: ['a'], steps: [], output: { format, plays } })
      return estimateBytes(planOf(r, [gif(1024, 640, 3, 600)]), r.output) - 2048
    }
    for (const format of ['mp4', 'webm-vp9', 'webm-av1'])
      expect(one(format, 10) / one(format, 1), format).toBeCloseTo(10, 1)
    expect(one('gif', 5)).toBe(one('gif', 0))
  })
})

describe('an animation → video is planned at the rate it’s made at', () => {
  it('a 3-frame, 600 ms GIF to MP4 or WebM: 30 fps, 18 frames, 600 ms', () => {
    for (const format of ['mp4', 'webm-vp9', 'webm-av1']) {
      const r = checkRecipe({ inputs: ['a'], steps: [], output: { format, plays: 1 } })
      expect(planOf(r, [gif(1024, 640, 3, 600)]), format).toMatchObject({
        fps: 30,
        frames: 18,
        durationMs: 600
      })
    }
    // A rate you pick still wins; a GIF stays at its own.
    const twelve = checkRecipe({
      inputs: ['a'],
      steps: [{ op: 'fps', fps: 12 }],
      output: { format: 'mp4', plays: 1 }
    })
    expect(planOf(twelve, [gif(1024, 640, 3, 600)])).toMatchObject({ fps: 12 })
    const asGif = checkRecipe({ inputs: ['a'], steps: [], output: { format: 'gif', plays: 0 } })
    expect(planOf(asGif, [gif(1024, 640, 3, 600)])).toMatchObject({ fps: 5, frames: 3 })
  })
})
