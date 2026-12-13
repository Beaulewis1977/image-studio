// The Model manager (1.9.0): your prices for new chat models (settings,
// price tables, bounds). The send path, hiding and fallback have their own
// tests below in this file as they're built. Fake servers only.

import { afterEach, describe, expect, it } from 'vitest'
import { applySettingsPatch, loadSettings } from '../src/shared/settings-schema'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { costOf } from '../src/shared/pricing'
import { newModelInfo, NEW_MODEL_DEFAULTS } from '../src/shared/new-models'
import { boundChat as boundOpenAI } from '../src/main/providers/openai/prices'
import { boundChat as boundGemini } from '../src/main/providers/gemini/prices'
import { chatHarness, type ChatHarness } from './chat-harness'

const NOVA = { provider: 'openai', model: 'gpt-7-nova' }
const G5 = { provider: 'google', model: 'gemini-5-flash' }

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

describe('your entries for new chat models (settings)', () => {
  it('a settings file from before 1.9.0 loads with none', () => {
    const old = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>
    delete old.models
    expect(loadSettings(old).models).toEqual({ added: {} })
  })

  it('a price must be more than $0; blank is unknown', () => {
    const entry = { ...NEW_MODEL_DEFAULTS, inputUsd: 8, outputUsd: 40 }
    const ok = applySettingsPatch(DEFAULT_SETTINGS, {
      models: { added: { 'openai:gpt-7-nova': entry } }
    })
    expect(ok.models.added['openai:gpt-7-nova']).toEqual(entry)
    expect(() =>
      applySettingsPatch(DEFAULT_SETTINGS, {
        models: { added: { 'openai:gpt-7-nova': { ...entry, inputUsd: 0 } } }
      })
    ).toThrow(/inputUsd/)
    expect(
      applySettingsPatch(DEFAULT_SETTINGS, {
        models: { added: { 'openai:gpt-7-nova': { ...entry, outputUsd: null } } }
      }).models.added['openai:gpt-7-nova'].outputUsd
    ).toBeNull()
  })

  it('what it can do follows your entry (images only when ticked; never tools, PDFs or effort)', () => {
    const m = newModelInfo(NOVA, {
      ...NEW_MODEL_DEFAULTS,
      inputUsd: 8,
      outputUsd: 40,
      vision: true
    })
    expect(m.priceHint).toBe('$8 in · $40 out / 1M tokens (your prices)')
    expect(m.chat).toEqual({
      streaming: true,
      maxOutputTokens: 4096,
      functionTools: false,
      imageInput: true,
      pdfInput: false
    })
  })
})

describe('prices for new chat models', () => {
  it('OpenAI: input, cached input at your input price, cache writes at 1.25×, output', async () => {
    h = await chatHarness('mm-prices')
    h.settings.models.added = {
      'openai:gpt-7-nova': { ...NEW_MODEL_DEFAULTS, inputUsd: 8, outputUsd: 40 },
      'google:gemini-5-flash': { ...NEW_MODEL_DEFAULTS, inputUsd: 0.5, outputUsd: 3 },
      // A mapped model: the bundled price wins (yours goes after it).
      'openai:gpt-6.2-sol': { ...NEW_MODEL_DEFAULTS, inputUsd: 99, outputUsd: 99 }
    }
    const tables = h.registry.prices()
    const line = (model: typeof NOVA, unit: string, quantity: number) => ({
      category: 'chat' as const,
      model,
      unit: unit as never,
      quantity
    })
    const usd = (model: typeof NOVA, unit: string): number =>
      costOf([line(model, unit, 1_000_000)], tables).usd
    expect(usd(NOVA, 'input_token')).toBe(8)
    expect(usd(NOVA, 'cached_input_token')).toBe(8)
    expect(usd(NOVA, 'cache_write_token')).toBe(10)
    expect(usd(NOVA, 'output_token')).toBe(40)
    // Its dated snapshot uses the family's prices.
    expect(usd({ ...NOVA, model: 'gpt-7-nova-2026-12-08' }, 'output_token')).toBe(40)
    expect(usd(G5, 'input_token')).toBe(0.5)
    expect(usd(G5, 'output_token')).toBe(3)
    expect(usd({ provider: 'openai', model: 'gpt-6.2-sol' }, 'input_token')).toBe(2)
    // The picker shows them.
    const nova = h.registry.model(NOVA)!
    expect(nova.priceHint).toMatch(/\$8 in · \$40 out/)
    // Not entered: unknown, never $0.
    h.settings.models.added = {}
    expect(costOf([line(NOVA, 'input_token', 1000)], h.registry.prices()).unknown).toBe(true)
  })

  it('bounds: every input token as a cache write (OpenAI); none past the known rates', () => {
    const size = { bytes: 1000, items: 2, images: [] }
    expect(boundOpenAI('gpt-7-nova', size)?.find((l) => l.unit !== 'output_token')?.unit).toBe(
      'cache_write_token'
    )
    expect(boundOpenAI('gpt-7-nova', { ...size, bytes: 272_001 })).toBeNull()
    // A mapped model keeps its long-context bound.
    expect(boundOpenAI('gpt-6.2-sol', { ...size, bytes: 300_000 })).not.toBeNull()
    expect(boundGemini('gemini-5-flash', size)).not.toBeNull()
    expect(boundGemini('gemini-5-flash', { ...size, bytes: 200_001 })).toBeNull()
    expect(boundGemini('gemini-4-neon', { ...size, bytes: 300_000 })).not.toBeNull()
  })
})
