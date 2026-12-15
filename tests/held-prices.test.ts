// Rule 2 of 1.9.1: a request settles at the prices it was held with. The
// prices are recorded with its job (heldPrices) and settlement reads them back
// (asHeld): a model the job names uses only what it had then; any other model,
// and a job from before 1.9.1, uses today's prices. Pure functions, no I/O.

import { describe, expect, it } from 'vitest'
import {
  asHeld,
  costOf,
  costOfLines,
  heldPrices,
  type PriceTable,
  type PriceTables
} from '../src/shared/pricing'
import type { UsageLine } from '../src/shared/providers/types'

const SOL = { provider: 'openai', model: 'gpt-6.2-sol' }
const SUNBURST = { provider: 'openai', model: 'gpt-image-2.6-sunburst' }
const STAND_IN = { provider: 'openai', model: 'gpt-image-2.5-sunburst' }
const NEW = { provider: 'openai', model: 'gpt-6.3-astra' }
const FLASH = { provider: 'google', model: 'gemini-3.5-flash-lite' }

function table(provider: string, entries: [string, string, number, number?][]): PriceTable {
  return {
    provider,
    checked: '2026-12-14',
    sources: ['https://example.invalid/prices'],
    entries: entries.map(([model, unit, usd, long]) => ({
      model,
      unit: unit as PriceTable['entries'][number]['unit'],
      usd,
      per: 1_000_000,
      ...(long !== undefined ? { longContext: { aboveTokens: 272_000, usd: long } } : {})
    }))
  }
}

const today = (solIn = 2, newIn?: number): PriceTables => ({
  openai: table('openai', [
    ['gpt-6.2-sol', 'input_token', solIn, solIn * 2],
    ['gpt-6.2-sol', 'output_token', 10],
    ['gpt-image-2.6-sunburst', 'image_output_token', 30],
    ['gpt-image-2.5-sunburst', 'image_output_token', 30],
    ['gpt-6.2-astra', 'input_token', 8],
    ...(newIn !== undefined
      ? [['gpt-6.3-astra', 'input_token', newIn] as [string, string, number]]
      : [])
  ]),
  google: table('google', [['gemini-3.5-flash-lite', 'input_token', 0.1]])
})

const line = (
  model: { provider: string; model: string },
  unit: UsageLine['unit'],
  quantity: number,
  contextTokens?: number
): UsageLine => ({
  category: unit.startsWith('image') ? 'image' : 'chat',
  model,
  unit,
  quantity,
  ...(contextTokens ? { contextTokens } : {})
})

describe('held prices (1.9.1)', () => {
  it('records only the named models’ entries, by family (a dated id counts as its family)', () => {
    const held = heldPrices([{ ...SOL, model: 'gpt-6.2-sol-2026-11-01' }, SUNBURST], today())
    expect(held.models).toEqual(['openai:gpt-6.2-sol', 'openai:gpt-image-2.6-sunburst'])
    expect(held.tables.openai.entries.map((e) => `${e.model} ${e.unit}`)).toEqual([
      'gpt-6.2-sol input_token',
      'gpt-6.2-sol output_token',
      'gpt-image-2.6-sunburst image_output_token'
    ])
    expect(held.tables.google).toBeUndefined()
  })

  it('a named model settles at its held price after today’s is raised; others at today’s', () => {
    const held = heldPrices([SOL], today(2))
    const usage = [line(SOL, 'input_token', 1_000_000), line(FLASH, 'input_token', 1_000_000)]
    const later = asHeld(today(3), held)
    const cost = costOf(usage, later)
    expect(cost.lines[0].usd).toBeCloseTo(2, 12)
    // Not named by the job: today's.
    expect(cost.lines[1].usd).toBeCloseTo(0.1, 12)
    // Another OpenAI model the job didn't name: today's too.
    expect(costOf([line({ ...SOL, model: 'gpt-6.2-astra' }, 'input_token', 1e6)], later).usd).toBe(
      8
    )
  })

  it('its long-context price is kept with it', () => {
    const held = heldPrices([SOL], today(2))
    const cost = costOf([line(SOL, 'input_token', 1_000_000, 300_000)], asHeld(today(5), held))
    expect(cost.usd).toBeCloseTo(4, 12)
  })

  it('a model with no price when it was held stays unpriced after you price it', () => {
    const held = heldPrices([NEW], today(2))
    expect(held.models).toContain('openai:gpt-6.3-astra')
    const cost = costOf([line(NEW, 'input_token', 1_000)], asHeld(today(2, 1.5), held))
    expect(cost.unknown).toBe(true)
    expect(cost.lines[0].usd).toBeNull()
  })

  it('a model priced when it was held keeps that price after you take its price away', () => {
    const held = heldPrices([NEW], today(2, 1.5))
    const cost = costOf([line(NEW, 'input_token', 1_000_000)], asHeld(today(2), held))
    expect(cost.unknown).toBe(false)
    expect(cost.usd).toBeCloseTo(1.5, 12)
  })

  it('a stand-in the job named settles at its held price', () => {
    const held = heldPrices([SUNBURST, STAND_IN], today())
    const raised = today()
    raised.openai!.entries = raised.openai!.entries.map((e) =>
      e.model === STAND_IN.model ? { ...e, usd: 60 } : e
    )
    const cost = costOf([line(STAND_IN, 'image_output_token', 1_000_000)], asHeld(raised, held))
    expect(cost.usd).toBeCloseTo(30, 12)
  })

  it('no held prices (a job from before 1.9.1), or a malformed record: today’s tables as they are', () => {
    const t = today(3)
    expect(asHeld(t, undefined)).toBe(t)
    expect(asHeld(t, { models: 'x', tables: {} } as never)).toBe(t)
    expect(asHeld(t, { models: [], tables: null } as never)).toBe(t)
  })

  it('a malformed entry anywhere ([null], {}): the whole job at today’s prices (round 1 of the review)', () => {
    const t = today(3)
    const good = heldPrices([SOL], today(2))
    for (const bad of [null, {}, { model: 'gpt-6.2-sol', unit: 'input_token', usd: 2 }]) {
      const held = {
        ...good,
        tables: { openai: { entries: [...good.tables.openai.entries, bad] } }
      } as never
      expect(asHeld(t, held)).toBe(t)
    }
    expect(asHeld(t, { ...good, models: ['openai:gpt-6.2-sol', 7] } as never)).toBe(t)
    expect(asHeld(t, { ...good, tables: { openai: null } } as never)).toBe(t)
    // The same record, whole: its held price.
    expect(costOf([line(SOL, 'input_token', 1e6)], asHeld(t, good)).usd).toBeCloseTo(2, 12)
  })

  it('costOfLines adds lines exactly as costOf does (a pre-1.9.1 reply’s total is unchanged)', () => {
    const usage = [
      line(SOL, 'input_token', 1_234_567),
      line(SOL, 'output_token', 7_654),
      line(SUNBURST, 'image_output_token', 4_160),
      line(NEW, 'input_token', 99)
    ]
    const t = today(2)
    const whole = costOf(usage, t)
    const steps = [...costOf(usage.slice(0, 2), t).lines, ...costOf(usage.slice(2), t).lines]
    expect(costOfLines(steps)).toEqual(whole)
  })
})
