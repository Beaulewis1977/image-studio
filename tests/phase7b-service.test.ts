// Phase 7b: the conversion service around the toolkit: at most two at once
// (the rest wait, queued), a quick preview that's never saved, the filters a
// build has, and quitting: running conversions are stopped, nothing
// half-made is kept, and nothing new starts.

import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ConvertJob } from '../src/shared/recipe'
import { checkRecipe } from '../src/shared/recipe'
import { filtersNeeded, planOf, previewRecipe } from '../src/shared/recipe-plan'
import { parseFilters } from '../src/main/media/ffmpeg-run'
import { ConvertService, CONVERT_TMP, MAX_RUNNING } from '../src/main/media/convert'
import type { FfmpegTool } from '../src/main/media/ffmpeg-tool'
import { convertHarness, type ConvertHarness } from './convert-harness'
import { until } from './until'

let c: ConvertHarness | undefined
afterEach(async () => {
  await c?.h.close()
  c = undefined
})

const gifTo = (id: string, format = 'webp') => ({
  inputs: [id],
  steps: [],
  output: { format, plays: format === 'mp4' ? 1 : 0 }
})

/** Resolves when a change for that job matches. */
const when = (s: ConvertService, id: string, ok: (j: ConvertJob) => boolean) =>
  new Promise<ConvertJob>((resolve) => {
    const off = s.onChange((j) => {
      if (j.id === id && ok(j)) {
        off()
        resolve(j)
      }
    })
  })

describe('the service (fake ffmpeg)', () => {
  it('at most two run at once; the third waits, queued, then runs', async () => {
    c = await convertHarness('7b-limit', { FAKE_FFMPEG: 'slow' })
    expect(MAX_RUNNING).toBe(2)
    const a = await c.convert.start(gifTo(c.gif.id))
    const b = await c.convert.start(gifTo(c.gif.id))
    // Queued as it starts (said in what start returns, and in its first change).
    const t = await c.convert.start(gifTo(c.gif.id))
    expect(t.queued).toBe(true)
    expect(c.convert.list().find((j) => j.id === t.id)?.queued).toBe(true)
    const done = await Promise.all(
      [a, b, t].map((j) => when(c!.convert, j.id, (x) => x.state !== 'running'))
    )
    expect(done.map((j) => j.state)).toEqual(['done', 'done', 'done'])
    expect(done[2].queued).toBeUndefined()
  })

  it('Stop while waiting: cancelled, never run', async () => {
    c = await convertHarness('7b-limit-stop', { FAKE_FFMPEG: 'slow' })
    const a = await c.convert.start(gifTo(c.gif.id))
    const b = await c.convert.start(gifTo(c.gif.id))
    const ends = [a, b].map((j) => when(c!.convert, j.id, (x) => x.state !== 'running'))
    const t = await c.convert.start(gifTo(c.gif.id))
    expect(t.queued).toBe(true)
    const count = c.h.db.assets.list().length
    c.convert.cancel(t.id)
    expect((await when(c.convert, t.id, (j) => j.state !== 'running')).state).toBe('cancelled')
    // The other two still finish.
    expect((await Promise.all(ends)).map((j) => j.state)).toEqual(['done', 'done'])
    expect(c.h.db.assets.list()).toHaveLength(count + 2)
  })

  it('a preview: small, never saved, never shown as a conversion', async () => {
    c = await convertHarness('7b-preview')
    const seen: ConvertJob[] = []
    c.convert.onChange((j) => seen.push(j))
    const count = c.h.db.assets.list().length
    const p = await c.convert.preview(gifTo(c.gif.id, 'mp4'), 'panel-1')
    // A video previews as an animated WebP.
    expect(p.mime).toBe('image/webp')
    expect(Buffer.from(p.bytes.subarray(0, 4)).toString('latin1')).toBe('RIFF')
    expect(c.h.db.assets.list()).toHaveLength(count)
    expect(seen).toEqual([])
    expect(await readdir(join(c.h.dataDir, CONVERT_TMP))).toEqual([])
  })

  it('a preview can be stopped', async () => {
    c = await convertHarness('7b-preview-stop', { FAKE_FFMPEG: 'slow' })
    const p = c.convert.preview(gifTo(c.gif.id), 'panel-2')
    setTimeout(() => c!.convert.cancelPreview('panel-2'), 100)
    await expect(p).rejects.toThrow(/Stopped/)
  })

  it('quitting: running ones are stopped, nothing kept, nothing new starts', async () => {
    c = await convertHarness('7b-quit', { FAKE_FFMPEG: 'hang' })
    const count = c.h.db.assets.list().length
    const j = await c.convert.start(gifTo(c.gif.id))
    // Its ffmpeg is running (it has reported progress), so quitting must stop it.
    await until(
      'the conversion’s ffmpeg to report progress',
      () => (c!.convert.list().find((x) => x.id === j.id)?.progress ?? 0) > 0,
      (again) => c!.convert.onChange(() => again())
    )
    const t0 = Date.now()
    await c.convert.close()
    expect(Date.now() - t0).toBeLessThan(2_500)
    expect(c.convert.list().find((x) => x.id === j.id)?.state).toBe('cancelled')
    expect(c.h.db.assets.list()).toHaveLength(count)
    expect(await readdir(join(c.h.dataDir, CONVERT_TMP))).toEqual([])
    await expect(c.convert.start(gifTo(c.gif.id))).rejects.toThrow(/closing/)
    await expect(c.convert.preview(gifTo(c.gif.id), 'x')).rejects.toThrow(/closing/)
  })

  it('a build without a filter: the steps that need it are refused, with why', async () => {
    c = await convertHarness('7b-filters')
    const ffmpeg = {
      status: () => ({ ...c!.ffmpeg.status(), filters: ['hue'] }),
      exe: () => c!.ffmpeg.exe()
    } as unknown as FfmpegTool
    const convert = new ConvertService({
      dataDir: c.h.dataDir,
      db: c.h.db,
      images: c.h.images,
      ffmpeg
    })
    await expect(
      convert.start({ ...gifTo(c.gif.id), steps: [{ op: 'caption', text: 'hi' }] })
    ).rejects.toThrow(/no “overlay” filter/)
    await expect(
      convert.start({ ...gifTo(c.gif.id), steps: [{ op: 'look', grayscale: true }] })
    ).resolves.toMatchObject({ state: 'running' })
  })
})

describe('filters and previews (pure)', () => {
  it('which filters a recipe needs', () => {
    const r = checkRecipe({
      kind: 'stack',
      layout: 'grid',
      inputs: ['a', 'b', 'c'],
      steps: [
        { op: 'caption', text: 'x' },
        { op: 'interpolate', fps: 30, mode: 'motion' },
        { op: 'boomerang' },
        { op: 'look', brightness: 0.2, blur: 1 },
        { op: 'watermark', assetId: 'w', opacity: 0.5 }
      ],
      output: { format: 'gif', plays: 0 }
    })
    expect(filtersNeeded(r).sort()).toEqual(
      [
        'colorchannelmixer',
        'gblur',
        'lutrgb',
        'minterpolate',
        'overlay',
        'reverse',
        'xstack'
      ].sort()
    )
    expect(filtersNeeded(checkRecipe(gifTo('a')))).toEqual([])
  })

  it('a -filters list is read for the toolkit’s filters only', () => {
    expect(
      parseFilters(
        'Filters:\n ------\n TS drawtext          V->V       Draw text\n .S hstack            N->V       Stack\n .. abench            A->A       x\n TS hue               V->V       x\n'
      )
    ).toEqual(['hstack', 'hue'])
  })

  it('a preview is small, short, slow and never "fit under"', () => {
    const clip = { width: 1024, height: 768, moving: true, durationMs: 10_000, fps: 30 }
    const r = checkRecipe({
      inputs: ['a'],
      steps: [{ op: 'crop', aspect: '1:1' }],
      output: { format: 'mp4', plays: 2, maxMb: 5 }
    })
    const p = previewRecipe(r, planOf(r, [clip]))
    expect(p.limitMs).toBe(3000)
    expect(p.recipe.output).toEqual({ format: 'webp', plays: 0, quality: 70, lossless: false })
    expect(p.recipe.steps).toEqual([
      { op: 'crop', aspect: '1:1' },
      { op: 'scale', width: 320 },
      { op: 'fps', fps: 12 }
    ])
    // GIF keeps its format and colours; extracted frames show as one contact sheet.
    const g = checkRecipe({ ...gifTo('a', 'gif'), output: { format: 'gif', plays: 0, colors: 16 } })
    expect(previewRecipe(g, planOf(g, [clip])).recipe.output).toEqual({
      format: 'gif',
      plays: 0,
      colors: 16
    })
    const f = checkRecipe({
      inputs: ['a'],
      steps: [],
      output: { format: 'png', plays: 1, pick: { mode: 'frames', count: 10 } }
    })
    const fp = previewRecipe(f, planOf(f, [clip]))
    expect(fp.recipe.output.pick).toEqual({ mode: 'sheet', cols: 4, rows: 3 })
    expect(fp.limitMs).toBe(0)
    // An SVG: drawn small, short and slow.
    const s = checkRecipe({
      kind: 'svg',
      inputs: ['s'],
      svg: { width: 1000, durationMs: 9000, fps: 30 },
      steps: [],
      output: { format: 'gif', plays: 0 }
    })
    expect(
      previewRecipe(s, planOf(s, [{ width: 100, height: 100, moving: false }])).recipe.svg
    ).toEqual({
      width: 320,
      durationMs: 3000,
      fps: 12
    })
  })
})
