// Phase 14c: print sizes. Integer maths from mm or inches at a PPI to pixels,
// the size a model is asked for, and the copy an image keeps. Fake servers
// only: no test here calls a real API.

import { afterEach, describe, expect, it } from 'vitest'
import {
  STARTER_PRINT_SIZES,
  describeRequest,
  formatLength,
  guidePixels,
  guidesSvg,
  parseLength,
  printFits,
  printPixels,
  printProblem,
  printRequest,
  requestFor,
  restoreSize,
  toPixels,
  type PrintSize
} from '../src/shared/print'
import { loadSettings, printSizeSchema } from '../src/shared/settings-schema'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import type { CustomSizeRules } from '../src/shared/providers/types'
import { chatHarness, type ChatHarness } from './chat-harness'
import { checkOverrides } from '../src/main/chat/validate'

/** GPT Image 2.5 / 2.6 (the image generation guide, checked 2026-12-03). */
const RULES: CustomSizeRules = {
  multipleOf: 16,
  maxEdge: 3840,
  minPixels: 655_360,
  maxPixels: 8_294_400,
  maxAspect: 3
}

const card = (ppi: number): PrintSize => ({
  id: 'ezra',
  name: 'Ezra card',
  unit: 'mm',
  width: 69_000,
  height: 94_000,
  ppi,
  bleed: 3_000,
  safeInset: 3_000,
  corner: 3_500
})

describe('lengths and pixels', () => {
  it('parses lengths into whole thousandths without floating point', () => {
    expect(parseLength('69')).toBe(69_000)
    expect(parseLength('2.72')).toBe(2_720)
    expect(parseLength('0,125')).toBe(125)
    expect(parseLength('3.7')).toBe(3_700)
    for (const bad of ['', '1.2345', '-1', '1e3', 'abc', '2000001'])
      expect(parseLength(bad)).toBeNull()
    expect(formatLength(2_720)).toBe('2.72')
    expect(formatLength(69_000)).toBe('69')
  })

  it('the Ezra card in mm: 1630 × 2220 at 600 PPI, 815 × 1110 at 300', () => {
    expect(printPixels(card(600))).toEqual({ width: 1630, height: 2220 })
    expect(printPixels(card(300))).toEqual({ width: 815, height: 1110 })
  })

  it('inches are exact where floating point is not (2.72 × 600 = 1632)', () => {
    expect(2.72 * 600).not.toBe(1632) // the trap the integer maths avoids
    expect(toPixels(2_720, 'in', 600)).toBe(1632)
    expect(toPixels(3_700, 'in', 300)).toBe(1110)
  })

  it('rounds half up', () => {
    // 0.5 px exactly: 127 µm at 100 PPI = 0.5 px.
    expect(toPixels(127, 'mm', 100)).toBe(1)
    expect(toPixels(126, 'mm', 100)).toBe(0)
  })

  it('guides in pixels', () => {
    expect(guidePixels(card(600))).toEqual({ bleed: 71, safe: 71, corner: 83 })
  })

  it('guides drawn over the image: the document fitted and centred, trim and safe area inside', () => {
    const svg = guidesSvg(card(300), 816, 1120)
    expect(svg).toContain('width="816" height="1120"')
    // 815 × 1110 inside 816 × 1120: what Save for print keeps (1 and 10 px trimmed, split evenly).
    const doc =
      /data-guide="document" x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)"/.exec(
        svg
      )!
    expect(doc.slice(1).map(Number)).toEqual([0, 5, 815, 1110])
    expect(svg).toContain('data-guide="trim"')
    expect(svg).toContain('data-guide="safe"')
    expect(
      guidesSvg(
        { ...card(300), bleed: undefined, safeInset: undefined, corner: undefined },
        816,
        1120
      )
    ).not.toContain('trim')
  })
})

describe('Undo after removing a print size', () => {
  const a: PrintSize = { id: 'a', name: 'A', unit: 'in', width: 4_000, height: 6_000, ppi: 300 }
  const b: PrintSize = { ...a, id: 'b', name: 'B' }
  const c: PrintSize = { ...a, id: 'c', name: 'C' }

  it('brings back only the one removed: an edit or a second removal meanwhile stays', () => {
    // A removed, then C edited and B removed before A's Undo.
    const now = [{ ...c, ppi: 600 }]
    expect(restoreSize(now, a, () => 'new')).toEqual([{ ...c, ppi: 600 }, a])
  })

  it('under another id or name when that one is taken now', () => {
    const now = [
      { ...b, id: 'a' },
      { ...c, name: 'a' }
    ]
    const back = restoreSize(now, a, () => 'new').at(-1)!
    expect(back).toMatchObject({ id: 'new', name: 'A (2)' })
    expect(printProblem(back)).toBeNull()
  })

  it('a full list (100) refuses it and changes nothing', () => {
    const full = Array.from({ length: 100 }, (_, i) => ({ ...a, id: `s${i}`, name: `S${i}` }))
    expect(() => restoreSize(full, c, () => 'new')).toThrow('The list is full: remove a size first')
    expect(full).toHaveLength(100)
  })
})

describe('the size a model is asked for', () => {
  it('the smallest allowed size covering the target with the same shape', () => {
    expect(requestFor(card(600), RULES)).toMatchObject({ width: 1632, height: 2224, fit: 'trim' })
    expect(requestFor(card(300), RULES)).toMatchObject({ width: 816, height: 1120, fit: 'trim' })
  })

  it('too big: the largest size with that shape, and the enlargement (shirt, A4)', () => {
    const shirt = printRequest({ width: 3600, height: 4800 }, RULES)!
    expect(shirt).toMatchObject({ width: 2480, height: 3312, fit: 'enlarge', factor: 1.45 })
    const a4 = printRequest({ width: 2480, height: 3508 }, RULES)!
    expect(a4).toMatchObject({ width: 2416, height: 3424, fit: 'enlarge', factor: 1.03 })
  })

  it('too small: the smallest size with that shape (Save for print reduces it)', () => {
    expect(printRequest({ width: 600, height: 600 }, RULES)).toMatchObject({
      width: 816,
      height: 816,
      fit: 'reduce'
    })
  })

  it('never offers a size the model can’t make', () => {
    for (const s of STARTER_PRINT_SIZES) {
      const r = requestFor({ ...s, id: 'x' }, RULES)!
      expect(r).not.toBeNull()
      expect(r.width % 16).toBe(0)
      expect(r.height % 16).toBe(0)
      expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(3840)
      expect(r.width * r.height).toBeGreaterThanOrEqual(655_360)
      expect(r.width * r.height).toBeLessThanOrEqual(8_294_400)
    }
    // Longer than 3:1: can't be made at all.
    expect(printRequest({ width: 600, height: 2400 }, RULES)).toBeNull()
  })

  it('says what it does', () => {
    const p = card(600)
    expect(describeRequest(p, requestFor(p, RULES)!)).toBe(
      '1630 × 2220 px · 69 × 94 mm · 600 PPI → makes 1632 × 2224'
    )
  })

  it('applies only while the size and format are the ones it set', () => {
    const p = card(300)
    expect(printFits(p, { size: '816x1120', format: 'png' }, RULES)).toBe(true)
    expect(printFits(p, { size: '1024x1024', format: 'png' }, RULES)).toBe(false)
    expect(printFits(p, { size: '816x1120', format: 'gif' }, RULES)).toBe(false)
    expect(printFits(p, { size: '816x1120', format: 'png' }, undefined)).toBe(false)
  })
})

describe('print sizes in settings', () => {
  it('checks a print size', () => {
    expect(printProblem(card(600))).toBeNull()
    expect(printProblem({ ...card(600), ppi: 10 })).toMatch(/PPI/)
    expect(printProblem({ ...card(600), bleed: 40_000 })).toMatch(/fit/)
    expect(printSizeSchema.safeParse(card(600)).success).toBe(true)
    expect(printSizeSchema.safeParse({ ...card(600), extra: 1 }).success).toBe(false)
  })

  it('an older settings file gets none; a broken entry doesn’t lose the rest of the settings', () => {
    expect(loadSettings({ theme: 'dark' }).print).toEqual({ sizes: [] })
    const s = loadSettings({ ...DEFAULT_SETTINGS, print: { sizes: [{ id: 'x' }] } })
    expect(s.print.sizes).toEqual([])
    expect(s.theme).toBe(DEFAULT_SETTINGS.theme)
  })

  it('the starters are valid, with unique names', () => {
    for (const p of STARTER_PRINT_SIZES) expect(printProblem({ ...p, id: 'x' })).toBeNull()
    expect(new Set(STARTER_PRINT_SIZES.map((p) => p.name)).size).toBe(STARTER_PRINT_SIZES.length)
  })
})

describe('an image keeps the print size it was made for', () => {
  let h: ChatHarness | undefined
  afterEach(async () => {
    await h?.close()
    h = undefined
  })

  const send = async (x: ChatHarness, size: string, print?: PrintSize) => {
    const s = x.chat.createSession()
    const d = x.draft('Draw a frog card', { mode: 'direct', ...(print ? { print } : {}) })
    await x.chat.send(s.id, { ...d, image: { ...d.image, size } })
    await x.idle(s.id)
    const posted = x.fake.responses.bodies.filter((b) => b.path === '/v1/images/generations')
    return {
      sent: posted.at(-1)?.body as Record<string, unknown>,
      asset: x.db.assets
        .list()
        .filter((a) => a.source !== 'upload')
        .at(-1)!
    }
  }

  it('None in a chat is an explicit null: accepted, saved, and a project default never comes back', async () => {
    expect(checkOverrides({ print: null })).toEqual({ print: null })
    h = await chatHarness('print-none')
    const p = h.chat.createProject('Cards', { defaults: { print: card(300) } })
    const s = h.chat.createSession(p.id)
    expect(h.chat.defaults(s.id).print).toMatchObject({ name: 'Ezra card' })
    h.chat.setOverrides(s.id, { print: null })
    await h.restart()
    expect(h.chat.defaults(s.id).print).toBeNull()
  })

  it('sends the real size, never anything about print in the prompt, and keeps a copy', async () => {
    h = await chatHarness('print-keep')
    const p = card(300)
    const { sent, asset } = await send(h, '816x1120', p)
    expect(sent.size).toBe('816x1120')
    expect(sent.prompt).toBe('Draw a frog card')
    expect(asset.print).toEqual(p)
  })

  it('a print size that no longer matches the size isn’t kept', async () => {
    h = await chatHarness('print-stale')
    const { asset } = await send(h, '1024x1024', card(300))
    expect(asset.print).toBeUndefined()
  })
})
