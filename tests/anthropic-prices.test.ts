// Claude prices (1.13.0): the three kinds of input each at its own price, the
// step for long prompts, and estimates and bounds that never count low.

import { describe, expect, it } from 'vitest'
import { applyOverrides, boundLines, costOf, type PriceOverride } from '../src/shared/pricing'
import type { UsageLine } from '../src/shared/providers/types'
import { CHAT_ROWS } from '../src/main/providers/anthropic/capabilities'
import {
  anthropicPrices,
  boundChat,
  chatUsage,
  estimateChat,
  imageTokens,
  newModelPrices,
  type AnthropicUsage
} from '../src/main/providers/anthropic/prices'
import { boundChat as openaiBound, openaiPrices } from '../src/main/providers/openai/prices'

const tables = { anthropic: anthropicPrices() }
const usd = (lines: UsageLine[] | null): number => {
  const c = costOf(lines!, tables)
  expect(c.unknown).toBe(false)
  return c.usd
}
const used = (model: string, u: AnthropicUsage): number => usd(chatUsage(model, u))
const HAIKU = 'claude-haiku-5-5'
const OPUS = 'claude-opus-5-6'

describe('usage → cost', () => {
  it('uncached input, cache writes, cache reads and output each count once, at their own price', () => {
    // Anthropic's own worked numbers: 10,000 uncached, 40,000 read, 15,000 out on Opus 5.6.
    expect(
      used(OPUS, { input_tokens: 10_000, cache_read_input_tokens: 40_000, output_tokens: 15_000 })
    ).toBeCloseTo(0.04 + 0.008 + 0.3, 10)
    expect(
      used(OPUS, {
        input_tokens: 1_000,
        cache_creation_input_tokens: 10_000,
        cache_creation: { ephemeral_1h_input_tokens: 4_000 },
        output_tokens: 0
      })
    ).toBeCloseTo((1_000 * 4 + 6_000 * 5 + 4_000 * 8) / 1e6, 10)
  })

  it('Haiku 5.5: every input token counts toward the 100,000 step, cached ones too', () => {
    const at = (read: number): number =>
      used(HAIKU, { input_tokens: 1_000, cache_read_input_tokens: read, output_tokens: 1_000 })
    expect(at(99_000)).toBeCloseTo((1_000 * 0.1 + 99_000 * 0.01 + 1_000 * 0.5) / 1e6, 12)
    expect(at(99_001)).toBeCloseTo((1_000 * 0.5 + 99_001 * 0.05 + 1_000 * 2.5) / 1e6, 12)
  })

  it('every mapped model has all five prices, writes at 1.25 and 2 times the input', () => {
    for (const { id } of CHAT_ROWS) {
      const of = (unit: string) =>
        tables.anthropic.entries.find((e) => e.model === id && e.unit === unit)?.usd
      const input = of('input_token')!
      expect(input).toBeGreaterThan(0)
      expect(of('cache_write_token')).toBeCloseTo(input * 1.25, 10)
      expect(of('cache_write_long_token')).toBeCloseTo(input * 2, 10)
      expect(of('cached_input_token')).toBeLessThan(input)
      expect(of('output_token')).toBeGreaterThan(input)
    }
  })
})

describe('estimates and bounds never count low', () => {
  it('a bound covers the dearest way its tokens can be billed', () => {
    const size = { bytes: 50_000, items: 10, images: [{}, { width: 280, height: 280 }] }
    for (const { id } of CHAT_ROWS) {
      const bound = usd(boundChat(id, size)!.filter((l) => l.unit !== 'output_token'))
      const total = 50_000 + 804 + imageTokens(id, {}) + 100
      for (const u of [
        { input_tokens: total },
        { cache_creation_input_tokens: total },
        { cache_read_input_tokens: total }
      ])
        expect(bound).toBeGreaterThanOrEqual(used(id, { ...u, output_tokens: 0 }))
    }
  })

  it('a bound over Haiku’s step uses the higher prices, for its output too', () => {
    const l = boundChat(HAIKU, { bytes: 120_000, items: 1, images: [] })!
    const c = costOf(l, tables)
    expect(c.lines.find((x) => x.unit === 'output_token')!.usd).toBeCloseTo(2.5 / 1e6, 12)
  })

  it('a PDF: the model’s whole input limit', () => {
    const l = boundChat(HAIKU, { bytes: 0, items: 0, images: [], pdfs: 1 })!
    expect(l.find((x) => x.unit === 'cache_write_token')!.quantity).toBe(1_000_000)
  })

  it('an estimate counts 2.5 characters a token, at the cache-write price', () => {
    const l = estimateChat(OPUS, 25_000, 0)
    expect(l.find((x) => x.unit === 'cache_write_token')!.quantity).toBe(10_000)
    expect(l.some((x) => x.unit === 'cached_input_token')).toBe(false)
  })

  it('images: 28 × 28 patches, up to the model’s most', () => {
    expect(imageTokens(OPUS, { width: 1000, height: 1000 })).toBe(1_296)
    expect(imageTokens(OPUS, { width: 3840, height: 2160 })).toBe(4_784)
    expect(imageTokens('claude-haiku-4-5-20251001', { width: 1920, height: 1080 })).toBe(1_568)
    expect(imageTokens(OPUS, {})).toBe(4_784)
  })

  it('a new model: your two prices cover every unit; past 100,000 tokens or with a PDF, no bound', () => {
    const mine = { inputUsd: 3, outputUsd: 15, tools: true, vision: true, maxOutput: 8_000 }
    const t = { anthropic: { ...tables.anthropic, entries: newModelPrices('claude-nova-6', mine) } }
    const u = {
      input_tokens: 10,
      cache_creation_input_tokens: 10,
      cache_read_input_tokens: 10,
      output_tokens: 10
    }
    expect(costOf(chatUsage('claude-nova-6', u), t).unknown).toBe(false)
    expect(boundChat('claude-nova-6', { bytes: 10, items: 1, images: [] })).not.toBeNull()
    expect(boundChat('claude-nova-6', { bytes: 100_001, items: 1, images: [] })).toBeNull()
    expect(boundChat('claude-nova-6', { bytes: 10, items: 1, images: [], pdfs: 1 })).toBeNull()
  })
})

describe('a bound covers its bill whatever prices you set (review 1, 2)', () => {
  // The dearest and the cheapest order of a model's rates, turned round.
  const M = 1e6
  const OVERRIDES: Record<string, PriceOverride[]> = {
    none: [],
    'normal output over the long one': [{ model: HAIKU, unit: 'output_token', usd: 5 }],
    'normal write over the long one': [{ model: HAIKU, unit: 'cache_write_token', usd: 4 }],
    'plain input over the write': [
      { model: HAIKU, unit: 'input_token', usd: 3 },
      { model: HAIKU, unit: 'input_token', usd: 6, long: true }
    ],
    'cache reads over everything': [{ model: HAIKU, unit: 'cached_input_token', usd: 9 }]
  }

  it.each(Object.keys(OVERRIDES))('%s', (name) => {
    const t = { anthropic: applyOverrides(tables.anthropic, OVERRIDES[name]) }
    for (const bytes of [10_000, 90_000, 120_000, 400_000]) {
      const lines = boundChat(HAIKU, { bytes, items: 1, images: [] })!
      const bound = costOf(boundLines(lines), t)
      const of = (out: boolean): number =>
        bound.lines
          .filter((l) => (l.unit === 'output_token') === out)
          .reduce((s, l) => s + l.usd!, 0)
      for (const tokens of [bytes / 4, bytes / 2, bytes])
        for (const u of [
          { input_tokens: tokens },
          { cache_creation_input_tokens: tokens },
          { cache_read_input_tokens: tokens }
        ]) {
          const bill = costOf(chatUsage(HAIKU, { ...u, output_tokens: 45_000 }), t)
          expect(of(false) + of(true) * 45_000).toBeGreaterThanOrEqual(bill.usd - 1e-12)
        }
    }
  })

  it('OpenAI’s long prompts too', () => {
    const model = 'gpt-6.2-sol'
    const t = {
      openai: applyOverrides(openaiPrices(), [{ model, unit: 'output_token', usd: 40 }])
    }
    const lines = openaiBound(model, { bytes: 300_000, items: 1, images: [] })!
    const bound = costOf(boundLines(lines), t)
    expect(bound.lines.find((l) => l.unit === 'output_token')!.usd).toBeCloseTo(40 / M, 12)
  })

  it('a short prompt is never held at the long price', () => {
    const lines = boundChat(HAIKU, { bytes: 1_000, items: 1, images: [] })!
    expect(costOf(boundLines(lines), tables)).toMatchObject({ usd: costOf(lines, tables).usd })
  })
})
