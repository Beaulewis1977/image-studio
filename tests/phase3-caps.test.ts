// Phase 3, step 1: the capability map's edit details (checked 2026-11-19).
// input_fidelity only where the docs list it, markup and mask limits, and the
// "Retires" label for the models shutting down on 2026-12-01.

import { describe, expect, it } from 'vitest'
import {
  fidelityConfirmed,
  imageCapabilities,
  MAX_INPUT_BYTES
} from '../src/main/providers/openai/capabilities'
import { requestBody } from '../src/main/providers/openai/images'
import { imageToolConfig } from '../src/main/providers/openai/responses'
import { knownInfo } from '../src/main/providers/openai/model-info'
import { pickerGroups } from '../src/shared/picker'
import type { Catalog } from '../src/shared/providers/types'
import type { ContextImage, ImageOptions } from '../src/main/providers/types'

const opts = (extras: Record<string, string | number | boolean> = {}): ImageOptions => ({
  count: 1,
  partialImages: 0,
  extras
})
const img: ContextImage = {
  assetId: 'a1',
  handle: 'img_1',
  mime: 'image/png',
  load: async () => new Uint8Array([1, 2, 3])
}

describe('input_fidelity', () => {
  it('is confirmed only for gpt-image-1.5 (low, high) and gpt-image-1-mini (low)', () => {
    expect(fidelityConfirmed('gpt-image-1.5', 'high')).toBe(true)
    expect(fidelityConfirmed('gpt-image-1-mini', 'low')).toBe(true)
    expect(fidelityConfirmed('gpt-image-1-mini', 'high')).toBe(false)
    for (const m of [
      'chatgpt-image-latest',
      'gpt-image-2',
      'gpt-image-2.5-sunburst',
      'gpt-image-2.6-sunburst'
    ])
      expect(fidelityConfirmed(m, 'low')).toBe(false)
    expect(imageCapabilities('chatgpt-image-latest')?.inputFidelity).toBeUndefined()
  })

  it('is never sent where it isn’t confirmed, even if a stale option asks for it', async () => {
    const stale = opts({ inputFidelity: 'high' })
    const a = await requestBody({
      model: 'chatgpt-image-latest',
      prompt: 'x',
      options: stale,
      inputs: [img]
    })
    expect(a.body.input_fidelity).toBeUndefined()
    const b = await requestBody({
      model: 'gpt-image-1.5',
      prompt: 'x',
      options: stale,
      inputs: [img]
    })
    expect(b.body.input_fidelity).toBe('high')
    // Not on a new image (no inputs).
    const c = await requestBody({ model: 'gpt-image-1.5', prompt: 'x', options: stale, inputs: [] })
    expect(c.body.input_fidelity).toBeUndefined()
    expect(imageToolConfig('chatgpt-image-latest', stale).input_fidelity).toBeUndefined()
    expect(imageToolConfig('gpt-image-2.6-sunburst', stale).input_fidelity).toBeUndefined()
  })
})

describe('edit capabilities', () => {
  const info = knownInfo(
    () => undefined,
    () => false
  )
  const caps = (id: string) => info.find((m) => m.ref.model === id)?.image

  it('2.5 and 2.6 take markup; older models don’t; GIF output never takes a mask', () => {
    expect(caps('gpt-image-2.6-sunburst')?.markup).toBe(true)
    expect(caps('gpt-image-2.5-flare')?.markup).toBe(true)
    expect(caps('gpt-image-2')?.markup).toBe(false)
    expect(caps('gpt-image-2.6-flare')?.noMaskFormats).toEqual(['gif'])
    expect(caps('gpt-image-2.6-flare')?.inputs?.markupMaxPixels).toBe(16_777_216)
    expect(caps('gpt-image-2')?.inputs?.markupMaxPixels).toBeUndefined()
  })

  it('an input image fits a 20,971,520-character data URL', () => {
    const b64 = Math.ceil(MAX_INPUT_BYTES / 3) * 4
    expect(b64 + 'data:image/jpeg;base64,'.length).toBeLessThanOrEqual(20_971_520)
    expect(caps('gpt-image-2.6-sunburst')?.inputs?.maxBytes).toBe(MAX_INPUT_BYTES)
    expect(caps('gpt-image-2.6-sunburst')?.inputs?.types).toEqual([
      'image/png',
      'image/jpeg',
      'image/webp'
    ])
  })

  it('transparent backgrounds are offered on 2.6 (PNG or WebP only)', () => {
    const c = caps('gpt-image-2.6-sunburst')!
    expect(c.backgrounds).toContain('transparent')
    expect(c.alphaFormats).toEqual(['png', 'webp'])
  })
})

describe('retiring models in the Create picker', () => {
  it('shows “Retires” with the date for the models shutting down on 2026-12-01', () => {
    const now = new Date('2026-11-19T12:00:00Z')
    const catalog: Catalog = {
      providers: [{ id: 'openai', label: 'OpenAI', kind: 'builtin', hasKey: true }],
      models: knownInfo(
        () => undefined,
        () => false
      )
    }
    const r = pickerGroups(catalog, 'image', null, { favorites: [], recent: [] }, '', now)
    const items = r.groups.flatMap((g) => g.items)
    for (const id of ['gpt-image-1.5', 'gpt-image-1-mini', 'chatgpt-image-latest']) {
      const it = items.find((i) => i.ref.model === id)
      expect(it?.shutdownDate).toBe('2026-12-01')
      expect(it?.retiringSoon).toBe(true)
    }
    // Gone after the date.
    const later = pickerGroups(
      catalog,
      'image',
      null,
      { favorites: [], recent: [] },
      '',
      new Date('2026-12-02T08:00:00Z')
    )
    expect(later.groups.flatMap((g) => g.items).some((i) => i.ref.model === 'gpt-image-1.5')).toBe(
      false
    )
  })
})
