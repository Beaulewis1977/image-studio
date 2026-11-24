// Your own prices (Phase 8, A2): they replace the bundled ones they name in
// every estimate and cost; reset goes back to the bundled table.

import { describe, expect, it } from 'vitest'
import { applyOverrides, costOf, type PriceTable } from '../src/shared/pricing'
import { loadSettings, settingsSchema } from '../src/shared/settings-schema'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { openaiPrices } from '../src/main/providers/openai/prices'
import { ProviderRegistry } from '../src/main/providers/registry'
import type { Provider } from '../src/main/providers/types'

const sol = { provider: 'openai', model: 'gpt-6.2-sol' }
const table: PriceTable = {
  provider: 'openai',
  checked: '2026-11-18',
  sources: ['https://developers.openai.com/api/docs/pricing'],
  entries: [
    {
      model: 'gpt-6.2-sol',
      unit: 'input_token',
      usd: 2,
      per: 1_000_000,
      longContext: { aboveTokens: 272_000, usd: 4 }
    },
    { model: 'gpt-6.2-sol', unit: 'output_token', usd: 10, per: 1_000_000 }
  ]
}

describe('your own prices', () => {
  it('replace the normal or the long-context price they name, nothing else', () => {
    const t = applyOverrides(table, [
      { model: 'gpt-6.2-sol', unit: 'input_token', usd: 3 },
      { model: 'gpt-6.2-sol', unit: 'input_token', long: true, usd: 5 },
      { model: 'gpt-9', unit: 'input_token', usd: 1 }, // not in the table: left out
      { model: 'gpt-6.2-sol', unit: 'output_token', long: true, usd: 99 } // no long price
    ])
    expect(t.overridden).toBe(2)
    expect(t.entries[0]).toMatchObject({ usd: 3, longContext: { aboveTokens: 272_000, usd: 5 } })
    expect(t.entries[1]).toEqual(table.entries[1])
    expect(t).toMatchObject({ checked: '2026-11-18', sources: table.sources })
    // The bundled table itself is never changed.
    expect(table.entries[0].usd).toBe(2)
    expect(applyOverrides(table, undefined)).toMatchObject({
      overridden: 0,
      entries: table.entries
    })
  })

  it('never lower than the bundled price: a $0 or lower one is ignored (review of PR #24)', () => {
    const t = applyOverrides(table, [
      { model: 'gpt-6.2-sol', unit: 'input_token', usd: 0 },
      { model: 'gpt-6.2-sol', unit: 'output_token', usd: 9 },
      { model: 'gpt-6.2-sol', unit: 'input_token', long: true, usd: 1 }
    ])
    expect(t.overridden).toBe(0)
    expect(t.entries).toEqual(table.entries)
  })

  it('cost math uses them', () => {
    const lines = [
      { model: sol, unit: 'input_token' as const, quantity: 1_000_000, category: 'chat' as const }
    ]
    expect(costOf(lines, { openai: table }).usd).toBe(2)
    const mine = applyOverrides(table, [{ model: 'gpt-6.2-sol', unit: 'input_token', usd: 3 }])
    expect(costOf(lines, { openai: mine }).usd).toBe(3)
    // Over the long-context threshold, the long price (yours when you set one).
    const long = [{ ...lines[0], contextTokens: 300_000 }]
    expect(costOf(long, { openai: mine }).usd).toBe(4)
  })

  it('the registry applies them on every read, and keeps the bundled table for Settings', () => {
    const provider = {
      info: { id: 'openai', label: 'OpenAI', kind: 'builtin' },
      prices: () => openaiPrices(),
      onModelsChanged: () => () => undefined,
      hasKey: () => true
    } as unknown as Provider
    const r = new ProviderRegistry([provider])
    const mine: { list?: { model: string; unit: 'input_token'; usd: number }[] } = {}
    r.setPriceOverrides(() => mine.list)
    const bundled = r
      .prices()
      .openai!.entries.find((e) => e.model === 'gpt-6.2-sol' && e.unit === 'input_token')
    expect(bundled?.usd).toBe(2)
    mine.list = [{ model: 'gpt-6.2-sol', unit: 'input_token', usd: 2.5 }]
    expect(
      r.prices().openai!.entries.find((e) => e.model === 'gpt-6.2-sol' && e.unit === 'input_token')
        ?.usd
    ).toBe(2.5)
    expect(
      r
        .bundledPrices()[0]
        .entries.find((e) => e.model === 'gpt-6.2-sol' && e.unit === 'input_token')?.usd
    ).toBe(2)
  })

  it('the settings file takes them, an older file without them loads as none (its other settings kept), nonsense is refused', () => {
    const ok = structuredClone(DEFAULT_SETTINGS)
    ok.spending.providers.openai = {
      ...ok.spending.providers.openai,
      priceOverrides: [{ model: 'gpt-6.2-sol', unit: 'input_token', usd: 3 }]
    }
    expect(settingsSchema.safeParse(ok).success).toBe(true)
    const bad = structuredClone(ok)
    bad.spending.providers.openai.priceOverrides = [
      { model: 'gpt-6.2-sol', unit: 'input_token', usd: -1 }
    ]
    expect(settingsSchema.safeParse(bad).success).toBe(false)
    // A version 5 file (0.7.x): no priceOverrides, a credit set up.
    const old = structuredClone(DEFAULT_SETTINGS) as unknown as {
      spending: { providers: { openai: Record<string, unknown> } }
    }
    delete old.spending.providers.openai.priceOverrides
    ;(old.spending.providers.openai.credit as { monthlyUsd: number }).monthlyUsd = 42
    const loaded = loadSettings(old)
    expect(loaded.spending.providers.openai.priceOverrides).toEqual([])
    expect(loaded.spending.providers.openai.credit.monthlyUsd).toBe(42)
  })
})
