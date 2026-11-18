// The model pickers' lists: /v1/models matched to the capability map, with
// shut-down models left out, retiring ones dated, newer ones offered with
// common options only; and options kept valid when the model changes.

import { describe, expect, it } from 'vitest'
import {
  CHAT_FAMILIES,
  IMAGE_FAMILIES,
  familyOf,
  imageCapabilities,
  looksLikeChatModel,
  sizeIsExperimental,
  sizeProblem
} from '../src/shared/openai/capabilities'
import {
  buildCatalog,
  chatCapsFor,
  daysUntil,
  imageCapsFor,
  normalizeDate,
  retirementNote,
  type ApiModel
} from '../src/shared/openai/models'
import { coerceChat, coerceGeneration } from '../src/shared/openai/options'
import { pickerOptions } from '../src/shared/openai/picker'
import { DEFAULT_CHAT_MODEL, DEFAULT_IMAGE_MODEL, DEFAULT_SETTINGS } from '../src/shared/types'
import { FAKE_MODELS } from '../tools/fake-openai/models'

const NOW = new Date('2026-11-17T12:00:00Z')
const m = (id: string, shutdown_date: string | null = null): ApiModel => ({
  id,
  created: 0,
  owned_by: 'system',
  shutdown_date
})

describe('capability map', () => {
  it('knows the defaults, and every family once', () => {
    expect(imageCapabilities(DEFAULT_IMAGE_MODEL)?.recommended).toBe(true)
    expect(chatCapsFor(DEFAULT_CHAT_MODEL).recommended).toBe(true)
    const ids = [...IMAGE_FAMILIES, ...CHAT_FAMILIES].map((f) => f.family)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('maps a dated snapshot to its family', () => {
    expect(familyOf('gpt-image-2.5-sunburst-2026-09-08')).toBe('gpt-image-2.5-sunburst')
    expect(imageCapabilities('gpt-image-2.5-sunburst-2026-09-08')?.label).toBe(
      'GPT-Image 2.5 Sunburst'
    )
  })

  it('6.2 models never offer the reasoning effort the API rejects (none)', () => {
    for (const id of ['gpt-6.2-astra', 'gpt-6.2-sol'])
      expect(chatCapsFor(id).efforts).not.toContain('none')
  })

  it('only GPT-Image 2.5/2.6 go past High quality and take custom sizes', () => {
    expect(imageCapsFor('gpt-image-2').qualities).not.toContain('xhigh')
    expect(imageCapsFor('gpt-image-2.6-flare').qualities).toContain('max')
    expect(imageCapsFor('gpt-image-1.5').customSize).toBeUndefined()
  })

  it('tells special-purpose models from chat models', () => {
    expect(looksLikeChatModel('gpt-7-nova')).toBe(true)
    for (const id of [
      'gpt-realtime-2',
      'gpt-image-9',
      'gpt-4o-transcribe',
      'gpt-5.5-pro',
      'text-embedding-3-large'
    ])
      expect(looksLikeChatModel(id)).toBe(false)
  })
})

describe('custom sizes', () => {
  const caps = imageCapsFor('gpt-image-2.6-sunburst')
  it('takes valid sizes and the standard ones', () => {
    for (const s of ['auto', '1024x1024', '1536x864', '3840x2160', '2048x2048'])
      expect(sizeProblem(s, caps)).toBeNull()
  })
  it('explains what is wrong', () => {
    expect(sizeProblem('1000x1000', caps)).toMatch(/multiples of 16/)
    expect(sizeProblem('4096x2048', caps)).toMatch(/3840/)
    expect(sizeProblem('3840x1088', caps)).toMatch(/aspect ratio/)
    expect(sizeProblem('512x512', caps)).toMatch(/pixels/)
    expect(sizeProblem('big', caps)).toMatch(/WIDTHxHEIGHT/)
    expect(sizeProblem('1536x864', imageCapsFor('gpt-image-2'))).toMatch(/standard sizes/)
  })
  it('marks 2.5 sizes above 2560 × 1440 experimental, not 2.6', () => {
    expect(sizeIsExperimental('3840x2160', imageCapsFor('gpt-image-2.5-flare'))).toBe(true)
    expect(sizeIsExperimental('2560x1440', imageCapsFor('gpt-image-2.5-flare'))).toBe(false)
    expect(sizeIsExperimental('3840x2160', caps)).toBe(false)
  })
})

describe('buildCatalog', () => {
  const catalog = buildCatalog(FAKE_MODELS, NOW)

  it('lists image and chat models, recommended first', () => {
    expect(catalog.image[0].id).toBe('gpt-image-2.6-sunburst')
    expect(catalog.image[0].recommended).toBe(true)
    expect(catalog.chat[0].id).toBe('gpt-6.2-sol')
    expect(catalog.chat.map((c) => c.id)).toContain('gpt-6.2-astra')
    expect(catalog.otherCount).toBe(3) // embeddings, realtime, whisper
  })

  it('keeps shutdown dates and leaves shut-down models out', () => {
    const c = buildCatalog(
      [...FAKE_MODELS, m('gpt-image-1'), m('dall-e-3'), m('gpt-old', '2026-01-01')],
      NOW
    )
    expect(c.image.find((x) => x.id === 'gpt-image-1.5')?.shutdownDate).toBe('2026-12-01')
    expect(c.shutDown).toEqual(expect.arrayContaining(['gpt-image-1', 'dall-e-3']))
    expect(c.image.some((x) => x.id === 'gpt-image-1')).toBe(false)
    // A model shut down on the day: gone.
    const today = buildCatalog([m('gpt-image-1.5')], new Date('2026-12-01T08:00:00Z'))
    expect(today.image).toHaveLength(0)
  })

  it('offers a newer image model with common options only', () => {
    const c = buildCatalog([m('gpt-image-3-nova')], NOW)
    expect(c.image[0]).toMatchObject({ id: 'gpt-image-3-nova', known: false })
    expect(c.image[0].caps.qualities).toEqual(['auto', 'low', 'medium', 'high'])
  })

  it('reads shutdown_date as a date string or unix seconds', () => {
    expect(normalizeDate('2027-02-10')).toBe('2027-02-10')
    expect(normalizeDate(Date.parse('2027-02-10T00:00:00Z') / 1000)).toBe('2027-02-10')
    expect(normalizeDate(null)).toBeUndefined()
    expect(daysUntil('2026-12-01', NOW)).toBe(14)
    expect(retirementNote('2026-12-01', NOW)).toBe('Retiring Dec 1, 2026 (in 14 days)')
  })
})

describe('picker options', () => {
  it('groups current, snapshot and retiring models', () => {
    const opts = pickerOptions('image', buildCatalog(FAKE_MODELS, NOW), DEFAULT_IMAGE_MODEL)
    expect(opts.find((o) => o.id === 'gpt-image-2.6-sunburst')?.group).toBe('current')
    expect(opts.find((o) => o.id === 'gpt-image-2.5-sunburst-2026-09-08')?.group).toBe('snapshot')
    expect(opts.find((o) => o.id === 'gpt-image-2')?.group).toBe('retiring')
  })
  it('shows the chosen model even when the key can’t use it', () => {
    const opts = pickerOptions('chat', buildCatalog([m('gpt-6.2-sol')], NOW), 'gpt-6.2-astra')
    expect(opts.find((o) => o.id === 'gpt-6.2-astra')?.group).toBe('missing')
  })
  it('offers the known models before the list was read', () => {
    const opts = pickerOptions('chat', null, DEFAULT_CHAT_MODEL, NOW)
    expect(opts.every((o) => o.group === 'unchecked' || o.group === 'retiring')).toBe(true)
    expect(opts[0].id).toBe('gpt-6.2-sol')
  })
  it('without a models list, still never offers a model after its shutdown (PR #1 review)', () => {
    const dec2 = new Date('2026-12-02T08:00:00Z')
    const image = pickerOptions('image', null, DEFAULT_IMAGE_MODEL, dec2).map((o) => o.id)
    for (const gone of ['gpt-image-1.5', 'gpt-image-1-mini', 'chatgpt-image-latest', 'gpt-image-1'])
      expect(image).not.toContain(gone)
    expect(image).toContain('gpt-image-2') // retires Feb 10, 2027: still offered, dated
    const chat = pickerOptions('chat', null, DEFAULT_CHAT_MODEL, new Date('2026-12-12T00:00:00Z'))
    expect(chat.map((o) => o.id)).not.toContain('gpt-5')
    expect(chat.map((o) => o.id)).not.toContain('gpt-5-mini')
    // A chosen model that has shut down shows as unavailable, with its date.
    const chosen = pickerOptions('image', null, 'gpt-image-1.5', dec2).find(
      (o) => o.id === 'gpt-image-1.5'
    )
    expect(chosen).toMatchObject({
      group: 'missing',
      hint: 'Shut down on Dec 1, 2026: pick another'
    })
    // And before its date it's offered, as retiring.
    expect(pickerOptions('image', null, DEFAULT_IMAGE_MODEL, NOW).map((o) => o.id)).toContain(
      'gpt-image-1.5'
    )
  })
})

describe('coercing options to a model', () => {
  const gen = { ...DEFAULT_SETTINGS.generation }
  it('moves quality down to the best the model has', () => {
    const r = coerceGeneration({ ...gen, quality: 'max' }, imageCapsFor('gpt-image-2'))
    expect(r.value.quality).toBe('high')
    expect(r.changes).toEqual(['Quality: Max → High'])
  })
  it('drops a custom size the model can’t make', () => {
    expect(
      coerceGeneration({ ...gen, size: '1536x864' }, imageCapsFor('gpt-image-1.5')).value.size
    ).toBe('auto')
    expect(
      coerceGeneration({ ...gen, size: '1536x864' }, imageCapsFor('gpt-image-2.6-flare')).changes
    ).toEqual([])
  })
  it('keeps format, background and count consistent', () => {
    expect(
      coerceGeneration({ ...gen, format: 'svg', count: 4 }, imageCapsFor('gpt-image-2.6-sunburst'))
        .value.count
    ).toBe(1)
    expect(
      coerceGeneration({ ...gen, format: 'gif' }, imageCapsFor('gpt-image-2')).value.format
    ).toBe('png')
    expect(
      coerceGeneration(
        { ...gen, format: 'jpeg', background: 'transparent' },
        imageCapsFor('gpt-image-2.6-sunburst')
      ).value.background
    ).toBe('auto')
  })
  it('resets a reasoning effort the new chat model doesn’t take', () => {
    const r = coerceChat(
      { ...DEFAULT_SETTINGS.chat, reasoningEffort: 'max' },
      chatCapsFor('gpt-6.1-terra')
    )
    expect(r.value.reasoningEffort).toBe('default')
    expect(
      coerceChat(
        { ...DEFAULT_SETTINGS.chat, reasoningEffort: 'minimal' },
        chatCapsFor('gpt-6.2-astra')
      ).changes
    ).toEqual([])
  })
})
