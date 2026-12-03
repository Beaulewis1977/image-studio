// Phase 14c: Colour to transparent, one allow-listed recipe step (ffmpeg's
// colorkey) with fixed, range-checked arguments. The fake ffmpeg runs it;
// nothing here calls a real API.

import { afterEach, describe, expect, it } from 'vitest'
import { checkRecipe, RecipeError } from '../src/shared/recipe'
import { describeRecipe, filtersNeeded } from '../src/shared/recipe-plan'
import { NO_EXTRAS, panelRecipe, applyRecipe } from '../src/shared/convert-panel'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { buildArgs } from '../src/main/media/recipe-args'
import { recipeFromArgs } from '../src/main/tools/media-tools'
import { TOOLKIT_FILTERS } from '../src/shared/ffmpeg'
import { convertHarness, type ConvertHarness } from './convert-harness'

const key = (over: Record<string, unknown> = {}, format = 'png') => ({
  inputs: ['img1'],
  steps: [{ op: 'colorkey', color: '#00FF00', similarity: 12, blend: 5, ...over }],
  output: { format, plays: 1 }
})

describe('the colorkey step', () => {
  it('keeps only a #rrggbb colour and whole percentages in range', () => {
    expect(checkRecipe(key()).steps[0]).toEqual({
      op: 'colorkey',
      color: '#00ff00',
      similarity: 12,
      blend: 5
    })
    for (const color of ['green', '#0f0', '#00ff00;x', '0x00ff00', '#00ff00:similarity=1'])
      expect(() => checkRecipe(key({ color }))).toThrow(RecipeError)
    for (const similarity of [0, 101, -5])
      expect(() => checkRecipe(key({ similarity }))).toThrow(RecipeError)
    for (const blend of [-1, 101]) expect(() => checkRecipe(key({ blend }))).toThrow(RecipeError)
  })

  it('only with outputs that keep transparency', () => {
    for (const f of ['png', 'apng', 'webp-still', 'gif'])
      expect(() => checkRecipe(key({}, f))).not.toThrow()
    for (const f of ['jpeg', 'mp4', 'avif'])
      expect(() => checkRecipe(key({}, f))).toThrow(/transparency/)
  })

  it('builds a fixed filter: no free text reaches ffmpeg', () => {
    const r = checkRecipe(key())
    const b = buildArgs(r, {
      inputs: [
        {
          path: 'C:\\data\\convert-tmp\\job\\in0',
          demuxer: 'png_pipe',
          width: 64,
          height: 48,
          moving: false
        }
      ],
      outPath: 'C:\\data\\convert-tmp\\job\\out.png'
    })
    const graph = b.args.join(' ')
    expect(graph).toContain('format=rgba[s1]')
    expect(graph).toContain('colorkey=color=0x00ff00:similarity=0.12:blend=0.05,alphaextract')
    // The alpha kept is the lower of the original's and the key's.
    expect(graph).toContain('blend=all_mode=darken')
    expect(graph).toContain('alphamerge')
    // The preflight (panel and convert_media) checks every filter the graph uses.
    for (const f of ['colorkey', 'blend', 'alphaextract', 'alphamerge']) {
      expect(filtersNeeded(r)).toContain(f)
      expect(TOOLKIT_FILTERS).toContain(f)
    }
    expect(TOOLKIT_FILTERS).toContain('colorkey')
    expect(describeRecipe(r)).toContain('#00ff00 to transparent (tolerance 12%, soft edge 5%)')
  })

  it('the Conversions panel and a preset round-trip it', () => {
    const x = { ...NO_EXTRAS, colorkey: { color: '#ff00ff', similarity: 20, blend: 0 } }
    const opts = { ...DEFAULT_SETTINGS.animation, format: 'png' as const }
    const r = panelRecipe('convert', ['img1'], opts, null, x)
    expect(r.steps).toContainEqual({ op: 'colorkey', color: '#ff00ff', similarity: 20, blend: 0 })
    expect(applyRecipe(r, opts, NO_EXTRAS).x.colorkey).toEqual(x.colorkey)
  })

  it('convert_media maps transparent_color and its tolerance', () => {
    const r = recipeFromArgs(
      { format: 'png', transparent_color: '#FF00FF', transparent_tolerance: 30 },
      ['a']
    )
    expect(r.steps).toEqual([{ op: 'colorkey', color: '#ff00ff', similarity: 30, blend: 0 }])
    // A bad colour is refused by the recipe check, never passed on.
    const bad = recipeFromArgs({ format: 'png', transparent_color: 'red; rm' }, ['a'])
    expect(() => checkRecipe(bad)).toThrow(RecipeError)
  })
})

describe('a conversion with it (fake ffmpeg)', () => {
  let c: ConvertHarness | undefined
  afterEach(async () => {
    await c?.h.close()
    c = undefined
  })

  it('makes a new PNG (lineage convert); the original is untouched', async () => {
    c = await convertHarness('colorkey-run')
    const before = c.h.db.assets.get(c.still1.id)
    const done = await c.convert.convert({
      inputs: [c.still1.id],
      steps: [{ op: 'colorkey', color: '#c80000', similarity: 10, blend: 0 }],
      output: { format: 'png', plays: 1 }
    })
    expect(done).toMatchObject({ state: 'done' })
    const out = c.h.db.assets.get(done.assetId!)!
    expect(out.mime).toBe('image/png')
    expect(out.lineage).toMatchObject({ kind: 'convert', inputIds: [c.still1.id] })
    expect(c.h.db.assets.get(c.still1.id)).toEqual(before)
  })
})
