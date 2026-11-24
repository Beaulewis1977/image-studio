// Phase 7b: the Convert / Edit panel's choices as data (pure): which modes
// and formats the picked images allow, the recipe its settings make (nothing
// extra when nothing changed), presets back to settings; and presets saved
// in the main process (checked, without images or trim) going to the Trash.

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkRecipe, DEFAULT_ANIMATION } from '../src/shared/recipe'
import {
  applyRecipe,
  makesStill,
  modesFor,
  NO_EXTRAS,
  panelRecipe,
  presetRecipe
} from '../src/shared/convert-panel'
import { convertHarness, type ConvertHarness } from './convert-harness'
import { TrashService } from '../src/main/services/trash'

const gif = { animated: true, mime: 'image/gif' }
const png = { mime: 'image/png' }
const svg = { mime: 'image/svg+xml' }

describe('the panel (pure)', () => {
  it('modes from what’s picked', () => {
    expect(modesFor([gif])).toEqual(['convert', 'extract'])
    expect(modesFor([png])).toEqual(['convert'])
    expect(modesFor([svg])).toEqual(['svg'])
    expect(modesFor([png, png])).toEqual(['frames', 'stack'])
    expect(modesFor([gif, { media: 'video' as const }])).toEqual(['join', 'stack'])
    expect(modesFor([gif, png])).toEqual(['frames'])
    expect(makesStill('convert', false)).toBe(true)
    expect(makesStill('convert', true)).toBe(false)
    expect(makesStill('extract', true)).toBe(true)
    expect(makesStill('svg', false, 0)).toBe(true)
    expect(makesStill('svg', false, 2000)).toBe(false)
  })

  it('nothing changed: exactly 7a’s recipe', () => {
    const o = { ...DEFAULT_ANIMATION, format: 'gif' as const }
    expect(panelRecipe('convert', ['a'], o, null, NO_EXTRAS)).toEqual({
      inputs: ['a'],
      steps: [],
      output: { format: 'gif', plays: 0 }
    })
  })

  it('every setting becomes its step, and the recipe passes the main process’s check', () => {
    const r = panelRecipe(
      'convert',
      ['a'],
      { ...DEFAULT_ANIMATION, format: 'gif', fps: 12 },
      { startMs: 0, endMs: 900 },
      {
        ...NO_EXTRAS,
        crop: '1:1',
        rotate: 90,
        flipH: true,
        letterbox: '16:9',
        speed: 2,
        direction: 'boomerang',
        smoothFps: 30,
        fadeInMs: 100,
        look: { ...NO_EXTRAS.look, grayscale: true },
        caption: { ...NO_EXTRAS.caption, text: 'hi' },
        watermark: { assetId: 'w-1', position: 'top-left', widthPct: 10, opacity: 0.5 },
        colors: 64,
        dither: 'none',
        maxMb: 2
      }
    )
    // Smoothing replaces the frame rate.
    expect(r.steps.map((s) => s.op)).toEqual([
      'trim',
      'crop',
      'rotate',
      'flip',
      'letterbox',
      'speed',
      'boomerang',
      'interpolate',
      'fade',
      'look',
      'caption',
      'watermark'
    ])
    expect(r.output).toEqual({ format: 'gif', plays: 0, colors: 64, dither: 'none', maxMb: 2 })
    expect(() => checkRecipe(r)).not.toThrow()
  })

  it('a still output leaves timing out; kinds carry their own settings', () => {
    const x = { ...NO_EXTRAS, speed: 2, direction: 'reverse' as const, fadeInMs: 200 }
    const still = panelRecipe(
      'extract',
      ['a'],
      { ...DEFAULT_ANIMATION, format: 'png', fps: 10 },
      null,
      x
    )
    expect(still).toEqual({
      inputs: ['a'],
      steps: [],
      output: { format: 'png', plays: 1, pick: { mode: 'at', atMs: 0 } }
    })
    const stack = panelRecipe('stack', ['a', 'b'], { ...DEFAULT_ANIMATION, format: 'png' }, null, {
      ...NO_EXTRAS,
      layout: 'column'
    })
    expect(stack).toMatchObject({ kind: 'stack', layout: 'column', inputs: ['a', 'b'] })
    expect(stack).not.toHaveProperty('frameMs')
    const slides = panelRecipe('frames', ['a', 'b'], DEFAULT_ANIMATION, null, {
      ...NO_EXTRAS,
      crossfadeMs: 300
    })
    expect(slides).toMatchObject({ frameMs: 200, crossfadeMs: 300 })
    const drawn = panelRecipe(
      'svg',
      ['s'],
      { ...DEFAULT_ANIMATION, format: 'png', width: 512 },
      null,
      {
        ...NO_EXTRAS,
        svg: { width: 3000, durationMs: 0, fps: 24 }
      }
    )
    expect(drawn).toEqual({
      kind: 'svg',
      inputs: ['s'],
      svg: { width: 3000, durationMs: 0, fps: 24 },
      steps: [],
      output: { format: 'png', plays: 1 }
    })
  })

  it('a preset: saved without images or trim, and back to the same settings', () => {
    const x = {
      ...NO_EXTRAS,
      crop: '4:5' as const,
      look: { ...NO_EXTRAS.look, saturation: 1.5 },
      caption: { ...NO_EXTRAS.caption, text: 'Brand', box: true },
      colors: 128
    }
    const o = { ...DEFAULT_ANIMATION, format: 'gif' as const, fps: 15, width: 512, plays: 3 }
    const r = panelRecipe('convert', ['a'], o, { startMs: 0, endMs: 500 }, x)
    const p = presetRecipe(r)
    expect(p).not.toHaveProperty('inputs')
    expect(p.steps.some((s) => s.op === 'trim')).toBe(false)
    const back = applyRecipe(p, DEFAULT_ANIMATION, NO_EXTRAS)
    expect(back.opts).toMatchObject({ format: 'gif', fps: 15, width: 512, plays: 3 })
    expect(panelRecipe('convert', ['a'], back.opts, null, back.x)).toEqual({
      ...r,
      steps: r.steps.filter((s) => s.op !== 'trim')
    })
  })
})

describe('presets in the main process', () => {
  let c: ConvertHarness | undefined
  afterEach(async () => {
    await c?.h.close()
    c = undefined
  })

  it('checked, kept without images or trim; deleting moves it to the Trash (and back)', async () => {
    c = await convertHarness('7b-presets')
    const p = c.convert.savePreset({
      name: '  Square   GIF ',
      recipe: {
        inputs: ['secret-id'],
        steps: [
          { op: 'trim', startMs: 0, endMs: 10 },
          { op: 'crop', aspect: '1:1' }
        ],
        output: { format: 'gif', plays: 0 }
      }
    })
    expect(p).toMatchObject({
      name: 'Square GIF',
      recipe: { steps: [{ op: 'crop', aspect: '1:1' }], output: { format: 'gif', plays: 0 } }
    })
    expect(p.recipe).not.toHaveProperty('inputs')
    expect(() => c!.convert.savePreset({ name: '', recipe: p.recipe })).toThrow(/needs a name/)
    expect(() =>
      c!.convert.savePreset({
        name: 'bad',
        recipe: { steps: [{ op: 'shell', cmd: 'x' }], output: { format: 'gif', plays: 0 } }
      })
    ).toThrow(/isn’t an operation/)
    // A join's preset is checked with two stand-in clips.
    expect(
      c.convert.savePreset({
        name: 'Join',
        recipe: { kind: 'join', steps: [], output: { format: 'mp4', plays: 1 } }
      }).recipe
    ).toMatchObject({ kind: 'join' })
    expect(c.convert.presets().map((x) => x.name)).toEqual(['Join', 'Square GIF'])
    const trash = new TrashService({
      path: join(c.h.dataDir, 'trash.json'),
      roots: () => [c!.h.dataDir, c!.h.library],
      db: c.h.db,
      libraryDir: () => c!.h.library
    })
    await trash.load()
    const item = await trash.trash('recipePreset', p.id)
    expect(item.label).toBe('Conversion preset “Square GIF”')
    expect(c.convert.presets().map((x) => x.name)).toEqual(['Join'])
    await trash.restore([item.id])
    expect(c.convert.presets().map((x) => x.name)).toEqual(['Join', 'Square GIF'])
  })
})
