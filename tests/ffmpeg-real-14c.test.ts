// Phase 14c with a real ffmpeg (only when STUDIO_FFMPEG points at one; never
// in CI): colour to transparent keeps every other pixel, and Save for print's
// scale step gives the height it promises. Local files only.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkRecipe } from '../src/shared/recipe'
import { buildArgs, printScaleArgs } from '../src/main/media/recipe-args'
import { encodePng, pngPixels } from '../src/main/edits/png'
import { makeTemp, removeTemp } from './helpers'

const FF = process.env.STUDIO_FFMPEG ?? ''
const has = !!FF && existsSync(FF)
let dir = ''

beforeAll(async () => {
  dir = await makeTemp('ffmpeg-real-14c')
})
afterAll(async () => {
  await removeTemp(dir)
})

const run = (args: string[]): void => {
  execFileSync(
    FF,
    args.filter((a) => a !== '-progress' && a !== 'pipe:1'),
    { cwd: dir, stdio: 'pipe' }
  )
}

describe.runIf(has)('real ffmpeg (Phase 14c)', () => {
  it('colour to transparent: the magenta window goes, the frame stays', async () => {
    // A green frame with a flat magenta window in the middle.
    const src = encodePng(64, 48, (x, y) =>
      x >= 16 && x < 48 && y >= 12 && y < 36 ? [255, 0, 255, 255] : [20, 120, 40, 255]
    )
    const input = join(dir, 'frame.png')
    writeFileSync(input, src)
    const out = join(dir, 'keyed.png')
    const r = checkRecipe({
      inputs: ['a'],
      steps: [{ op: 'colorkey', color: '#ff00ff', similarity: 10, blend: 0 }],
      output: { format: 'png', plays: 1 }
    })
    run(
      buildArgs(r, {
        inputs: [{ path: input, demuxer: 'png_pipe', width: 64, height: 48, moving: false }],
        outPath: out
      }).args
    )
    const img = await pngPixels(readFileSync(out))
    const at = (x: number, y: number) => [
      ...img.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)
    ]
    expect(at(30, 20)[3]).toBe(0)
    expect(at(2, 2)).toEqual([20, 120, 40, 255])
  })

  it('colour to transparent never makes a transparent pixel opaque (the lower alpha is kept)', async () => {
    // Left half: half-transparent and fully transparent green; right half: opaque magenta.
    const src = encodePng(32, 16, (x, y) =>
      x >= 16 ? [255, 0, 255, 255] : y < 8 ? [20, 120, 40, 128] : [20, 120, 40, 0]
    )
    const input = join(dir, 'alpha.png')
    writeFileSync(input, src)
    const out = join(dir, 'alpha-keyed.png')
    const r = checkRecipe({
      inputs: ['a'],
      steps: [{ op: 'colorkey', color: '#ff00ff', similarity: 10, blend: 0 }],
      output: { format: 'png', plays: 1 }
    })
    run(
      buildArgs(r, {
        inputs: [{ path: input, demuxer: 'png_pipe', width: 32, height: 16, moving: false }],
        outPath: out
      }).args
    )
    const img = await pngPixels(readFileSync(out))
    const at = (x: number, y: number) => [
      ...img.data.subarray((y * 32 + x) * 4, (y * 32 + x) * 4 + 4)
    ]
    expect(at(2, 2)).toEqual([20, 120, 40, 128])
    expect(at(2, 12)[3]).toBe(0)
    expect(at(20, 4)[3]).toBe(0)
  })

  it('Save for print’s scale: the height follows and covers the target', async () => {
    const input = join(dir, 'small.png')
    writeFileSync(
      input,
      encodePng(400, 550, () => [10, 20, 30, 255])
    )
    const out = join(dir, 'scaled.png')
    run(printScaleArgs(input, 'png_pipe', 815, out))
    const img = await pngPixels(readFileSync(out))
    expect(img.width).toBe(815)
    // 550 × 815 / 400 = 1120.6: at least 1110, as the plan expects (1121).
    expect(img.height).toBe(1121)
  })
})
