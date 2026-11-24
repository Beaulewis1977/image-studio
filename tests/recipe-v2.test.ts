// Phase 7b: the recipe's new operations, kinds and outputs are checked
// against the allow-list, and planOf says what a recipe makes (or why it
// can't). Pure: no files, no ffmpeg.

import { describe, expect, it } from 'vitest'
import { captionText, checkRecipe, RecipeError } from '../src/shared/recipe'
import {
  describePlan,
  estimateBytes,
  nextTry,
  planOf,
  type PlanInput
} from '../src/shared/recipe-plan'

const gif = { inputs: ['a-1'], steps: [], output: { format: 'gif', plays: 0 } }
const anim: PlanInput = { width: 1024, height: 768, moving: true, durationMs: 2000, fps: 10 }
const still: PlanInput = { width: 1000, height: 500, moving: false }

describe('checkRecipe (7b)', () => {
  it('every new operation, with its values normalised', () => {
    const r = checkRecipe({
      ...gif,
      steps: [
        { op: 'crop', aspect: '9:16' },
        { op: 'rotate', deg: 90 },
        { op: 'flip', h: true, v: 'yes' },
        { op: 'letterbox', aspect: '1:1', color: '#FFCC00' },
        { op: 'speed', factor: 1.234 },
        { op: 'boomerang' },
        { op: 'interpolate', fps: 30 },
        { op: 'fade', inMs: 300 },
        { op: 'look', brightness: 0.2, grayscale: true },
        { op: 'caption', text: '  Hi\r\nthere  ', color: '#00FF00', box: true },
        { op: 'watermark', assetId: 'logo-1', opacity: 0.555 }
      ]
    })
    expect(r.steps).toEqual([
      { op: 'crop', aspect: '9:16' },
      { op: 'rotate', deg: 90 },
      { op: 'flip', h: true, v: false },
      { op: 'letterbox', aspect: '1:1', color: '#ffcc00' },
      { op: 'speed', factor: 1.23 },
      { op: 'boomerang' },
      { op: 'interpolate', fps: 30, mode: 'blend' },
      { op: 'fade', inMs: 300, outMs: 0 },
      {
        op: 'look',
        brightness: 0.2,
        contrast: 1,
        saturation: 1,
        grayscale: true,
        sharpen: 0,
        blur: 0
      },
      {
        op: 'caption',
        text: 'Hi\nthere',
        font: 'segoe',
        sizePct: 8,
        color: '#00ff00',
        position: 'bottom',
        box: true
      },
      {
        op: 'watermark',
        assetId: 'logo-1',
        position: 'bottom-right',
        widthPct: 20,
        opacity: 0.56
      }
    ])
  })

  it('refuses anything outside the lists and ranges', () => {
    const step = (s: object) => ({ ...gif, steps: [s] })
    const bad: unknown[] = [
      step({ op: 'crop', aspect: '21:9' }),
      step({ op: 'crop', aspect: 'iw/2' }),
      step({ op: 'rotate', deg: 45 }),
      step({ op: 'flip', h: false, v: false }),
      step({ op: 'letterbox', aspect: '1:1', color: 'red' }),
      step({ op: 'letterbox', aspect: '1:1', color: '#fff;drawtext' }),
      step({ op: 'speed', factor: 10 }),
      step({ op: 'interpolate', fps: 30, mode: 'warp' }),
      step({ op: 'fade', inMs: 0, outMs: 0 }),
      step({ op: 'look', blur: 100 }),
      step({ op: 'caption', text: '' }),
      step({ op: 'caption', text: 'x'.repeat(201) }),
      step({ op: 'caption', text: 'a\nb\nc\nd' }),
      step({ op: 'caption', text: 'hi', font: 'C:\\Windows\\Fonts\\evil.ttf' }),
      step({ op: 'caption', text: 'hi', position: 'x=0' }),
      step({ op: 'watermark', assetId: '../secrets' }),
      step({ op: 'watermark', assetId: 'a', widthPct: 90 }),
      { ...gif, steps: [{ op: 'reverse' }, { op: 'boomerang' }] },
      {
        ...gif,
        steps: [
          { op: 'fps', fps: 10 },
          { op: 'interpolate', fps: 30 }
        ]
      },
      { ...gif, steps: [{ op: 'interpolate', fps: 60 }] },
      { ...gif, output: { format: 'gif', plays: 0, colors: 1 } },
      { ...gif, output: { format: 'gif', plays: 0, dither: 'random' } },
      { ...gif, output: { format: 'webp', plays: 0, compression: 9 } },
      { ...gif, output: { format: 'gif', plays: 0, maxMb: 0 } },
      { ...gif, output: { format: 'png', plays: 1, pick: { mode: 'frames', count: 61 } } },
      { ...gif, output: { format: 'png', plays: 1, pick: { mode: 'sheet', cols: 1, rows: 1 } } },
      { ...gif, output: { format: 'png', plays: 1, pick: { mode: 'every' } } },
      { ...gif, kind: 'shell' },
      { ...gif, kind: 'join' },
      { ...gif, kind: 'stack', inputs: ['a', 'b', 'c', 'd', 'e'] },
      { ...gif, kind: 'stack', inputs: ['a', 'b'], layout: 'grid' },
      { ...gif, kind: 'stack', inputs: ['a', 'b'], layout: 'diagonal' },
      { ...gif, kind: 'join', inputs: Array.from({ length: 11 }, (_, i) => `c-${i}`) },
      { ...gif, kind: 'svg', inputs: ['a', 'b'] },
      { ...gif, kind: 'svg', svg: { width: 512 } },
      { ...gif, kind: 'svg', svg: { width: 512, durationMs: 60_000, fps: 30 } },
      { ...gif, kind: 'svg', svg: { width: 9000, durationMs: 1000 } }
    ]
    for (const b of bad) expect(() => checkRecipe(b), JSON.stringify(b)).toThrow(RecipeError)
  })

  it('stills have no timing; frames and joins make animations', () => {
    const png = { format: 'png', plays: 1 }
    expect(() => checkRecipe({ ...gif, output: png, steps: [{ op: 'speed', factor: 2 }] })).toThrow(
      /for animations/
    )
    // Trim says which part a still is taken from.
    expect(() =>
      checkRecipe({ ...gif, output: png, steps: [{ op: 'trim', startMs: 0, endMs: 500 }] })
    ).not.toThrow()
    expect(() => checkRecipe({ ...gif, inputs: ['a', 'b'], output: png })).toThrow(/animation/)
    expect(() => checkRecipe({ ...gif, kind: 'join', inputs: ['a', 'b'], output: png })).toThrow(
      /animation/
    )
    expect(checkRecipe({ ...gif, output: { ...png, plays: 5 } }).output.plays).toBe(1)
  })

  it('output options: only for the formats they belong to, with defaults', () => {
    expect(checkRecipe({ ...gif, output: { format: 'jpeg', plays: 1 } }).output).toEqual({
      format: 'jpeg',
      plays: 1,
      quality: 85
    })
    expect(checkRecipe({ ...gif, output: { format: 'avif', plays: 1 } }).output.quality).toBe(60)
    // Videos keep 7a's settings unless a quality is picked.
    expect(checkRecipe({ ...gif, output: { format: 'mp4', plays: 1 } }).output).toEqual({
      format: 'mp4',
      plays: 1
    })
    expect(
      checkRecipe({ ...gif, output: { format: 'mp4', plays: 1, quality: 40 } }).output.quality
    ).toBe(40)
    // Colours and dithering are GIF's; compression isn't JPEG's.
    expect(
      checkRecipe({ ...gif, output: { format: 'webp', plays: 0, colors: 16, dither: 'none' } })
        .output
    ).toEqual({ format: 'webp', plays: 0, quality: 80, lossless: false })
    expect(
      checkRecipe({ ...gif, output: { format: 'jpeg', plays: 1, compression: 3 } }).output
    ).not.toHaveProperty('compression')
    expect(
      checkRecipe({
        ...gif,
        output: { format: 'gif', plays: 0, colors: 64, dither: 'floyd_steinberg', maxMb: 1.234 }
      }).output
    ).toEqual({ format: 'gif', plays: 0, colors: 64, dither: 'floyd_steinberg', maxMb: 1.23 })
    // A pick only on stills.
    expect(
      checkRecipe({ ...gif, output: { format: 'gif', plays: 0, pick: { mode: 'at', atMs: 5 } } })
        .output
    ).not.toHaveProperty('pick')
  })

  it('kinds: join, stack and svg are written; convert and frames are inferred', () => {
    expect(checkRecipe({ ...gif, kind: 'join', inputs: ['a', 'b'] }).kind).toBe('join')
    expect(
      checkRecipe({ ...gif, kind: 'stack', inputs: ['a', 'b', 'c'], layout: 'grid' })
    ).toMatchObject({ kind: 'stack', layout: 'grid' })
    expect(checkRecipe({ ...gif, kind: 'stack', inputs: ['a', 'b'] }).layout).toBe('row')
    expect(
      checkRecipe({ ...gif, kind: 'svg', svg: { width: 600, durationMs: 2000, fps: 12 } }).svg
    ).toEqual({ width: 600, durationMs: 2000, fps: 12 })
    // An SVG still has no length.
    expect(
      checkRecipe({
        ...gif,
        kind: 'svg',
        svg: { width: 4096, durationMs: 2000, fps: 12 },
        output: { format: 'png', plays: 1, pick: { mode: 'at', atMs: 0 } }
      })
    ).toMatchObject({ svg: { width: 4096, durationMs: 0, fps: 0 }, output: { format: 'png' } })
    expect(() =>
      checkRecipe({
        ...gif,
        kind: 'svg',
        svg: { width: 512, durationMs: 1000 },
        steps: [{ op: 'trim', startMs: 0, endMs: 10 }]
      })
    ).toThrow(/length/)
  })

  it('a slideshow: the cross-fade is shorter than each frame, at 30 fps', () => {
    const frames = (crossfadeMs: number, frameMs = 1000) => ({
      inputs: ['a', 'b', 'c'],
      frameMs,
      crossfadeMs,
      steps: [],
      output: { format: 'mp4', plays: 1 }
    })
    expect(checkRecipe(frames(400)).crossfadeMs).toBe(400)
    expect(checkRecipe(frames(0))).not.toHaveProperty('crossfadeMs')
    expect(() => checkRecipe(frames(1000))).toThrow(/shorter/)
    expect(() => checkRecipe({ ...frames(10, 20), output: { format: 'gif', plays: 0 } })).toThrow(
      /at least 34 ms/
    )
  })

  it('caption text: control characters out, line breaks kept', () => {
    expect(captionText('a\u0000b\u001b[31mc\td')).toBe('ab[31mcd')
    expect(captionText('50% off: {now} %{pts} \\n "quoted" \'s')).toBe(
      '50% off: {now} %{pts} \\n "quoted" \'s'
    )
    expect(captionText('héllo 👋')).toBe('héllo 👋')
    expect(captionText('one\n\ntwo\n\n')).toBe('one\n\ntwo')
    // 200 characters (an emoji is one).
    expect(() => captionText('👋'.repeat(200))).not.toThrow()
  })
})

describe('planOf', () => {
  const plan = (r: object, ins: PlanInput[]) => planOf(checkRecipe(r), ins)

  it('size and shape: crop, rotate, scale, letterbox', () => {
    const p = plan(
      {
        ...gif,
        steps: [
          { op: 'crop', aspect: '1:1' },
          { op: 'rotate', deg: 90 },
          { op: 'scale', width: 300 },
          { op: 'letterbox', aspect: '16:9', color: '#000000' }
        ]
      },
      [anim]
    )
    expect(p).toMatchObject({ width: 534, height: 300, durationMs: 2000, fps: 10, frames: 20 })
    // 9:16 crop of a landscape picture keeps its height.
    expect(plan({ ...gif, steps: [{ op: 'crop', aspect: '9:16' }] }, [anim])).toMatchObject({
      width: 432,
      height: 768
    })
    // Videos are even.
    expect(
      plan({ ...gif, steps: [{ op: 'scale', width: 333 }], output: { format: 'mp4', plays: 2 } }, [
        anim
      ])
    ).toMatchObject({ width: 334, height: 250, durationMs: 4000 })
  })

  it('timing: trim, speed, boomerang, fps, and the limits', () => {
    const p = plan(
      {
        ...gif,
        steps: [
          { op: 'trim', startMs: 500, endMs: 5000 },
          { op: 'speed', factor: 0.5 },
          { op: 'boomerang' },
          { op: 'fps', fps: 25 }
        ]
      },
      [anim]
    )
    expect(p).toMatchObject({ durationMs: 6000, fps: 25, frames: 150 })
    expect(() =>
      plan({ ...gif, steps: [{ op: 'trim', startMs: 3000, endMs: 4000 }] }, [anim])
    ).toThrow(/after the end/)
    expect(() =>
      plan({ ...gif, steps: [{ op: 'reverse' }] }, [{ ...anim, durationMs: 21_000 }])
    ).toThrow(/at most 20 s/)
    expect(() =>
      plan({ ...gif, steps: [{ op: 'speed', factor: 0.25 }] }, [{ ...anim, durationMs: 200_000 }])
    ).toThrow(/over 10 minutes/)
  })

  it('a still: still outputs only, no timing', () => {
    expect(() => plan(gif, [still])).toThrow(/doesn’t move/)
    expect(() =>
      plan(
        {
          ...gif,
          output: { format: 'png', plays: 1 },
          steps: [{ op: 'trim', startMs: 0, endMs: 9 }]
        },
        [still]
      )
    ).toThrow(/doesn’t move/)
    expect(
      plan({ ...gif, output: { format: 'jpeg', plays: 1 }, steps: [{ op: 'rotate', deg: 270 }] }, [
        still
      ])
    ).toMatchObject({ width: 500, height: 1000, moving: false, frames: 1, files: 1, durationMs: 0 })
  })

  it('extract: several files, a contact sheet at most 4096 wide, a frame inside the clip', () => {
    const out = (pick: object) => ({ ...gif, output: { format: 'png', plays: 1, pick } })
    expect(plan(out({ mode: 'frames', count: 12 }), [anim]).files).toBe(12)
    expect(plan(out({ mode: 'sheet', cols: 8, rows: 2 }), [anim])).toMatchObject({
      width: 4096,
      height: 768,
      files: 1
    })
    expect(() => plan(out({ mode: 'at', atMs: 2500 }), [anim])).toThrow(/after the end/)
  })

  it('frames, join, stack and svg', () => {
    expect(
      plan(
        {
          inputs: ['a', 'b', 'c'],
          frameMs: 1000,
          crossfadeMs: 250,
          steps: [],
          output: { format: 'mp4', plays: 1 }
        },
        [still, still, still]
      )
    ).toMatchObject({ durationMs: 2500, fps: 30, width: 1000, height: 500 })
    expect(
      plan({ ...gif, kind: 'join', inputs: ['a', 'b'] }, [anim, { ...anim, durationMs: 500 }])
    ).toMatchObject({ durationMs: 2500, fps: 20 })
    expect(() => plan({ ...gif, kind: 'join', inputs: ['a', 'b'] }, [anim, still])).toThrow(
      /animations or videos/
    )
    expect(
      plan({ ...gif, kind: 'stack', inputs: ['a', 'b'] }, [anim, { ...anim, durationMs: 800 }])
    ).toMatchObject({ width: 2048, height: 768, durationMs: 800 })
    expect(
      plan(
        {
          ...gif,
          kind: 'stack',
          inputs: ['a', 'b', 'c'],
          layout: 'grid',
          output: { format: 'png', plays: 1 }
        },
        [still, still, still]
      )
    ).toMatchObject({ width: 2000, height: 1000, moving: false })
    expect(() => plan({ ...gif, kind: 'stack', inputs: ['a', 'b'] }, [anim, still])).toThrow(
      /not both/
    )
    expect(
      plan({ ...gif, kind: 'svg', svg: { width: 600, durationMs: 3000, fps: 12 } }, [
        { width: 300, height: 200, moving: false }
      ])
    ).toMatchObject({ width: 600, height: 400, durationMs: 3000, frames: 36 })
  })

  it('an estimate, and fit-under tries less each time', () => {
    const r = checkRecipe({ ...gif, output: { format: 'gif', plays: 0, maxMb: 1 } })
    const p = planOf(r, [anim])
    expect(estimateBytes(p, r.output)).toBeGreaterThan(1_000_000)
    expect(describePlan(p, 2.5 * 1024 * 1024)).toBe('about 2.5 MB · 2.00 s · 1024 × 768 · 10 fps')
    // GIF: 256 → 128 → 64 colours, then smaller.
    const t1 = nextTry(r, p, 4e6)!
    expect(t1.output.colors).toBe(128)
    const t2 = nextTry(t1, p, 3e6)!
    expect(t2.output.colors).toBe(64)
    const t3 = nextTry(t2, p, 2e6)!
    expect(t3.steps).toEqual([{ op: 'scale', width: 704 }])
    expect(nextTry(r, p, 1000)).toBeNull()
    // Lossy: lower quality, never below 10, then smaller.
    const w = checkRecipe({ ...gif, output: { format: 'webp', plays: 0, maxMb: 1 } })
    expect(nextTry(w, p, 2 * 1024 * 1024)!.output.quality).toBe(36)
    const low = checkRecipe({ ...gif, output: { format: 'jpeg', plays: 1, quality: 10, maxMb: 1 } })
    expect(nextTry(low, planOf(low, [anim]), 4e6)!.steps[0]).toMatchObject({ op: 'scale' })
    // Lossless WebP: lossy first.
    const ll = checkRecipe({
      ...gif,
      output: { format: 'webp', plays: 0, lossless: true, maxMb: 1 }
    })
    expect(nextTry(ll, p, 4e6)!.output).toMatchObject({ lossless: false, quality: 80 })
  })
})

describe('an animated SVG’s frames together (review 3 of PR #20)', () => {
  it('at most 300 million pixels in all (each frame goes to disk before encoding)', () => {
    const svg = (width: number, durationMs: number, fps: number) =>
      checkRecipe({
        kind: 'svg',
        inputs: ['s'],
        svg: { width, durationMs, fps },
        steps: [],
        output: { format: 'webm-vp9', plays: 1 }
      })
    const square = [{ width: 100, height: 100, moving: false }]
    // 600 frames at 1024 × 1024: 629 million pixels.
    expect(() => planOf(svg(1024, 20_000, 30), square)).toThrow(/too much to draw/)
    // 240 frames at 1024 × 1024: 252 million.
    expect(() => planOf(svg(1024, 10_000, 24), square)).not.toThrow()
  })
})
