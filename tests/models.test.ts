// The OpenAI provider's model list (/v1/models matched to its capability
// map: shut-down models left out, retiring ones dated, new chat models by a
// strict name rule with no guessed options, unknown image models never), the
// same in the app's common terms (ModelInfo), the
// pickers (grouped by provider, favorites, recent, keys), and options kept
// valid when the model changes (whatever its provider).

import { describe, expect, it } from 'vitest'
import {
  CHAT_FAMILIES,
  IMAGE_FAMILIES,
  familyOf,
  imageCapabilities,
  isNewChatModel
} from '../src/main/providers/openai/capabilities'
import { isNewChatModel as isNewGeminiChat } from '../src/main/providers/gemini/capabilities'
import {
  buildCatalog,
  chatCapsFor,
  imageCapsFor,
  type ApiModel
} from '../src/main/providers/openai/catalog'
import { catalogInfo, imageCaps, knownInfo } from '../src/main/providers/openai/model-info'
import { daysUntil, isShutDown, normalizeDate, retirementNote } from '../src/shared/dates'
import {
  coerceEffort,
  coerceImageOptions,
  sizeIsExperimental,
  sizeProblem
} from '../src/shared/options'
import { pickerGroups, pushRecent } from '../src/shared/picker'
import type { Catalog, ModelInfo } from '../src/shared/providers/types'
import { DEFAULT_CHAT_MODEL, DEFAULT_IMAGE_MODEL, DEFAULT_SETTINGS } from '../src/shared/types'
import { FAKE_MODELS } from '../tools/fake-openai/models'
import { FAKECO_MODELS } from '../tools/fake-provider-b/provider'

const NOW = new Date('2026-11-17T12:00:00Z')
const m = (id: string, shutdown_date: string | null = null): ApiModel => ({
  id,
  created: 0,
  owned_by: 'system',
  shutdown_date
})

function catalogOf(models: ModelInfo[], keyed: string[] = ['openai', 'fakeco']): Catalog {
  return {
    providers: [
      {
        id: 'openai',
        label: 'OpenAI',
        kind: 'builtin',
        hasKey: keyed.includes('openai'),
        fetchedAt: 1
      },
      {
        id: 'fakeco',
        label: 'Fakeco',
        kind: 'aggregator',
        hasKey: keyed.includes('fakeco'),
        thirdParty: { vendor: 'Fake Labs' }
      },
      { id: 'later', label: 'Later Inc', kind: 'builtin', hasKey: false }
    ],
    models
  }
}

describe('OpenAI capability map', () => {
  it('knows the defaults, and every family once', () => {
    expect(imageCapabilities(DEFAULT_IMAGE_MODEL.model)?.recommended).toBe(true)
    expect(chatCapsFor(DEFAULT_CHAT_MODEL.model).recommended).toBe(true)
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

  it('records what the docs don’t confirm (2026-11-18)', () => {
    // 2.6 in the Responses image tool: the docs disagree, so the app tries it and falls back.
    expect(imageCapsFor('gpt-image-2.6-sunburst').inTool).toBe('unconfirmed')
    expect(imageCapsFor('gpt-image-2.5-flare').unconfirmed).toEqual(
      expect.arrayContaining(['GIF output', 'SVG output'])
    )
    // SVG is for new images only (the guide: generations only).
    expect(imageCapsFor('gpt-image-2.6-sunburst').generateOnlyFormats).toEqual(['svg'])
    // gpt-5 and gpt-5-mini aren't in the image tool guide's list.
    expect(chatCapsFor('gpt-5').imageTool).toBe(false)
    expect(chatCapsFor('gpt-6.2-sol').imageTool).toBe(true)
  })

  it('a new chat model is only a strict name with no shutdown date (1.9.0)', () => {
    for (const id of ['gpt-7', 'gpt-7-nova', 'gpt-6.3-astra', 'gpt-6.3-astra-2026-12-01'])
      expect(isNewChatModel(id), id).toBe(true)
    for (const id of [
      // Mapped, image, configurations, special purposes, old naming, fine-tunes.
      'gpt-6.2-sol',
      'gpt-image-9',
      'gpt-6.3-astra-healthcare',
      'gpt-7-pro',
      'gpt-7-codex',
      'gpt-realtime-2',
      'gpt-4o',
      'gpt-4o-transcribe',
      'gpt-5-search-api',
      'gpt-oss-120b',
      'chat-latest',
      'text-embedding-3-large',
      'ft:gpt-6.2-sol:acme::abc123'
    ])
      expect(isNewChatModel(id), id).toBe(false)
    // A model with a shutdown date announced isn't new.
    expect(isNewChatModel('gpt-7-nova', '2027-06-01')).toBe(false)
    expect(isNewChatModel('gpt-4.1-mini-2025-04-14', '2027-01-14')).toBe(false)
  })

  it('a denied word anywhere in the id excludes it (round 1: P2 #13)', () => {
    for (const id of [
      'gpt-7-healthcare',
      'gpt-7-moderation',
      'gpt-7-preview',
      'gpt-7-video',
      'gpt-7-law',
      'gpt-7-latest',
      'gpt-7-exp'
    ])
      expect(isNewChatModel(id), id).toBe(false)
    for (const id of [
      'gemini-5-preview',
      'gemini-5-video',
      'gemini-5-realtime',
      'gemini-5-healthcare'
    ])
      expect(isNewGeminiChat(id), id).toBe(false)
    // Gemini Pro is a normal chat model there (it asks until priced); OpenAI pro stays out.
    expect(isNewGeminiChat('gemini-5-pro')).toBe(true)
    expect(isNewChatModel('gpt-7-pro')).toBe(false)
  })

  it('a new Gemini chat model: gemini-<version>-<word>[-lite], not on the not-offered list', () => {
    for (const id of ['gemini-5-flash', 'gemini-5-flash-lite', 'gemini-5-pro'])
      expect(isNewGeminiChat(id), id).toBe(true)
    for (const id of [
      'gemini-4-neon',
      'gemini-3.7-flash',
      'gemini-2.5-pro',
      'gemini-2.5-flash-lite',
      'gemini-5-flash-tts',
      'gemini-5-live',
      'gemini-5-flash-preview',
      'gemini-5-flash-image',
      'gemini-flash-latest',
      'gemini-embedding-3',
      'gemini-omni-2-flash',
      'gemma-5-31b-it',
      'lyria-4',
      'gemini-2.5-flash-preview-09-2025'
    ])
      expect(isNewGeminiChat(id), id).toBe(false)
  })
})

describe('sizes (common rules)', () => {
  const caps = imageCaps(imageCapsFor('gpt-image-2.6-sunburst'))
  it('takes valid sizes and the standard ones', () => {
    for (const s of ['auto', '1024x1024', '1536x864', '3840x2160', '2048x2048'])
      expect(sizeProblem(s, caps.sizes)).toBeNull()
  })
  it('explains what is wrong', () => {
    expect(sizeProblem('1000x1000', caps.sizes)).toMatch(/multiples of 16/)
    expect(sizeProblem('4096x2048', caps.sizes)).toMatch(/3840/)
    expect(sizeProblem('3840x1088', caps.sizes)).toMatch(/aspect ratio/)
    expect(sizeProblem('512x512', caps.sizes)).toMatch(/pixels/)
    expect(sizeProblem('big', caps.sizes)).toMatch(/WIDTHxHEIGHT/)
    expect(
      sizeProblem('1536x864', imageCaps(imageCapsFor('gpt-image-2')).sizes, 'GPT-Image 2')
    ).toMatch(/only takes these sizes/)
    // Aspect-ratio sizes (another provider's): only those presets.
    const fake = FAKECO_MODELS.find((x) => x.image?.sizes.presets.includes('16:9'))!.image!
    expect(sizeProblem('16:9', fake.sizes)).toBeNull()
    expect(sizeProblem('1024x1024', fake.sizes)).toMatch(/only takes/)
  })
  it('marks 2.5 sizes above 2560 × 1440 experimental, not 2.6', () => {
    expect(
      sizeIsExperimental('3840x2160', imageCaps(imageCapsFor('gpt-image-2.5-flare')).sizes)
    ).toBe(true)
    expect(
      sizeIsExperimental('2560x1440', imageCaps(imageCapsFor('gpt-image-2.5-flare')).sizes)
    ).toBe(false)
    expect(sizeIsExperimental('3840x2160', caps.sizes)).toBe(false)
  })
})

describe('buildCatalog (OpenAI)', () => {
  const catalog = buildCatalog(FAKE_MODELS, NOW)

  it('lists image and chat models, recommended first', () => {
    expect(catalog.image[0].id).toBe('gpt-image-2.6-sunburst')
    expect(catalog.image[0].recommended).toBe(true)
    expect(catalog.chat[0].id).toBe('gpt-6.2-sol')
    expect(catalog.chat.map((c) => c.id)).toContain('gpt-6.2-astra')
    // embeddings, realtime, whisper, a pro model, moderation, a fine-tune,
    // a configuration, a retiring model, an unmapped image model
    expect(catalog.otherCount).toBe(9)
    // The new chat model (and its snapshot) only, with no guessed options.
    expect(catalog.chat.filter((c) => !c.known).map((c) => c.id)).toEqual([
      'gpt-7-nova',
      'gpt-7-nova-2026-12-08'
    ])
    expect(catalog.chat.find((c) => c.id === 'gpt-7-nova')?.caps).toBeNull()
  })

  it('keeps shutdown dates and leaves shut-down models out', () => {
    const c = buildCatalog(
      [...FAKE_MODELS, m('gpt-image-1'), m('dall-e-3'), m('gpt-old', '2026-01-01')],
      NOW
    )
    expect(c.image.find((x) => x.id === 'gpt-image-1.5')?.shutdownDate).toBe('2026-12-01')
    expect(c.shutDown).toEqual(expect.arrayContaining(['gpt-image-1', 'dall-e-3']))
    expect(c.image.some((x) => x.id === 'gpt-image-1')).toBe(false)
    const today = buildCatalog([m('gpt-image-1.5')], new Date('2026-12-01T08:00:00Z'))
    expect(today.image).toHaveLength(0)
  })

  it("never offers an image model the map doesn't know (1.9.0)", () => {
    const c = buildCatalog([m('gpt-image-3-nova')], NOW)
    expect(c.image).toHaveLength(0)
    expect(c.chat).toHaveLength(0)
    expect(c.otherCount).toBe(1)
  })

  it('reads shutdown_date as a date string or unix seconds', () => {
    expect(normalizeDate('2027-02-10')).toBe('2027-02-10')
    expect(normalizeDate(Date.parse('2027-02-10T00:00:00Z') / 1000)).toBe('2027-02-10')
    expect(normalizeDate(null)).toBeUndefined()
    expect(daysUntil('2026-12-01', NOW)).toBe(14)
    expect(retirementNote('2026-12-01', NOW)).toBe('Retiring Dec 1, 2026 (in 14 days)')
  })
})

describe('the common catalog (what the window sees)', () => {
  const info = catalogInfo(buildCatalog(FAKE_MODELS, NOW), () => undefined)

  it('every model records its provider; chat models can drive the image tool with OpenAI image models', () => {
    expect(info.every((x) => x.ref.provider === 'openai')).toBe(true)
    const sol = info.find((x) => x.ref.model === 'gpt-6.2-sol')!
    expect(sol.chat?.functionTools).toBe(true)
    expect(sol.chat?.nativeImageTool?.imageModels).toContain('gpt-image-2.6-sunburst')
    const img = info.find((x) => x.ref.model === 'gpt-image-2.6-sunburst')!
    expect(img.image?.extras.map((e) => e.id)).toEqual(
      expect.arrayContaining(['complexity', 'moderation', 'compression'])
    )
    // Compression only applies to JPEG and WebP.
    expect(img.image?.extras.find((e) => e.id === 'compression')?.when).toEqual({
      format: ['jpeg', 'webp']
    })
    // A price line from the calculator formula.
    expect(img.priceHint).toMatch(/^≈ \$\d/)
  })

  it("a new chat model has no guessed options, and isn't an SVG author (1.9.0)", () => {
    const nova = info.find((x) => x.ref.model === 'gpt-7-nova')!
    expect(nova).toMatchObject({ known: false, label: 'gpt-7-nova', priceHint: 'Price not set' })
    expect(nova.chat).toEqual({
      streaming: true,
      maxOutputTokens: 4096,
      functionTools: false,
      imageInput: false,
      pdfInput: false
    })
    expect(info.find((x) => x.ref.model === 'gpt-7-nova-2026-12-08')?.label).toBe(
      'gpt-7-nova (2026-12-08)'
    )
    const svg = info
      .find((x) => x.ref.model === 'gpt-image-2.6-sunburst')!
      .image!.extras.find((e) => e.id === 'svgModel')
    const authors = svg?.kind === 'choice' ? svg.choices.map((c) => c.value) : []
    expect(authors).toContain('gpt-6.2-sol')
    expect(authors).not.toContain('gpt-7-nova')
  })

  it('without a models list, the known models are offered (shut-down ones never)', () => {
    const dec2 = new Date('2026-12-02T08:00:00Z')
    const known = knownInfo(
      () => undefined,
      (d) => isShutDown(d, dec2)
    )
    const ids = known.map((x) => x.ref.model)
    for (const gone of ['gpt-image-1.5', 'gpt-image-1-mini', 'chatgpt-image-latest'])
      expect(ids).not.toContain(gone)
    expect(ids).toContain('gpt-image-2')
  })
})

describe('pickers', () => {
  const openai = catalogInfo(buildCatalog(FAKE_MODELS, NOW), () => undefined)
  const all = catalogOf([...openai, ...FAKECO_MODELS])
  const prefs = { favorites: [] as string[], recent: [] as string[] }

  it('groups by provider, hides providers without a key, labels third-party ones', () => {
    const r = pickerGroups(all, 'image', DEFAULT_IMAGE_MODEL, prefs, '', NOW)
    expect(r.groups.map((g) => g.id)).toEqual(['provider:openai', 'provider:fakeco'])
    expect(r.groups[1].title).toBe('Fakeco (third-party)')
    expect(r.hiddenProviders).toBe(1)
    const noFake = pickerGroups(
      catalogOf([...openai, ...FAKECO_MODELS], ['openai']),
      'image',
      DEFAULT_IMAGE_MODEL,
      prefs,
      '',
      NOW
    )
    expect(noFake.groups.map((g) => g.id)).toEqual(['provider:openai'])
  })

  it('a kind shows only its models (chat, image, video)', () => {
    const video = pickerGroups(all, 'video', null, prefs, '', NOW)
    expect(video.groups.flatMap((g) => g.items).map((i) => i.ref.model)).toEqual(['fakeco-video-1'])
    const chat = pickerGroups(all, 'chat', DEFAULT_CHAT_MODEL, prefs, '', NOW)
    expect(
      chat.groups.flatMap((g) => g.items).every((i) => !i.ref.model.startsWith('gpt-image'))
    ).toBe(true)
  })

  it('favorites and recent go on top; search filters', () => {
    const p = {
      favorites: ['fakeco:fakeco-image-pro'],
      recent: pushRecent([], { provider: 'openai', model: 'gpt-image-2.6-flare' })
    }
    const r = pickerGroups(all, 'image', DEFAULT_IMAGE_MODEL, p, '', NOW)
    expect(r.groups[0]).toMatchObject({ id: 'favorites' })
    expect(r.groups[0].items[0].ref.model).toBe('fakeco-image-pro')
    expect(r.groups[1]).toMatchObject({ id: 'recent' })
    expect(r.groups[1].items[0].ref.model).toBe('gpt-image-2.6-flare')
    const q = pickerGroups(all, 'image', DEFAULT_IMAGE_MODEL, p, 'flare 2.6', NOW)
    expect(q.groups.flatMap((g) => g.items).map((i) => i.ref.model)).toEqual([
      'gpt-image-2.6-flare'
    ])
  })

  it('shows the chosen model when the key can’t use it, and retiring ones dated', () => {
    const r = pickerGroups(all, 'chat', { provider: 'openai', model: 'gpt-9-gone' }, prefs, '', NOW)
    expect(r.current?.unavailable).toMatch(/can’t use/)
    const later = pickerGroups(all, 'chat', { provider: 'later', model: 'x' }, prefs, '', NOW)
    expect(later.current?.unavailable).toMatch(/Add a Later Inc key/)
    const img = pickerGroups(all, 'image', DEFAULT_IMAGE_MODEL, prefs, '', NOW)
    const retiring = img.groups.flatMap((g) => g.items).find((i) => i.ref.model === 'gpt-image-1.5')
    expect(retiring).toMatchObject({ shutdownDate: '2026-12-01', retiringSoon: true })
  })
})

describe('coercing options to a model (any provider)', () => {
  const gen = { ...DEFAULT_SETTINGS.generation }
  const caps = (id: string) => imageCaps(imageCapsFor(id))
  it('moves quality down to the best the model has', () => {
    const r = coerceImageOptions({ ...gen, quality: 'max' }, caps('gpt-image-2'))
    expect(r.value.quality).toBe('high')
    expect(r.changes[0]).toBe('Quality: Max → High')
    // GPT-Image 2 has no complexity setting: the default one is dropped, and said so.
    expect(r.changes).toContain('Complexity: not used with This model (was High)')
    expect(r.value.extras.complexity).toBeUndefined()
  })
  it('drops a size the model can’t make', () => {
    expect(coerceImageOptions({ ...gen, size: '1536x864' }, caps('gpt-image-1.5')).value.size).toBe(
      'auto'
    )
    expect(
      coerceImageOptions({ ...gen, size: '1536x864' }, caps('gpt-image-2.6-flare')).changes
    ).toEqual([])
    // A provider with aspect ratios: its first preset.
    const fake = FAKECO_MODELS.find((x) => x.ref.model === 'fakeco-image-pro')!.image!
    expect(coerceImageOptions({ ...gen, size: '1536x864' }, fake).value.size).toBe('1:1')
  })
  it('keeps format, background and count consistent', () => {
    expect(
      coerceImageOptions({ ...gen, format: 'svg', count: 4 }, caps('gpt-image-2.6-sunburst')).value
        .count
    ).toBe(1)
    expect(coerceImageOptions({ ...gen, format: 'gif' }, caps('gpt-image-2')).value.format).toBe(
      'png'
    )
    expect(
      coerceImageOptions(
        { ...gen, format: 'jpeg', background: 'transparent' },
        caps('gpt-image-2.6-sunburst')
      ).value.background
    ).toBe('auto')
    // SVG isn't for edits.
    expect(
      coerceImageOptions({ ...gen, format: 'svg' }, caps('gpt-image-2.6-sunburst'), 'x', true).value
        .format
    ).toBe('png')
  })
  it('fills and checks a model’s own options', () => {
    const fake = FAKECO_MODELS.find((x) => x.ref.model === 'fakeco-image-pro')!.image!
    expect(coerceImageOptions({ ...gen, extras: { style: 'neon' } }, fake).value.extras.style).toBe(
      'vivid'
    )
    expect(
      coerceImageOptions({ ...gen, extras: { compression: 500 } }, caps('gpt-image-2.6-sunburst'))
        .value.extras.compression
    ).toBe(100)
  })
  it('moves a reasoning effort the new chat model doesn’t take to the nearest one it does', () => {
    // GPT-6.1 Sol: low … max (no none); GPT-5.5: none … xhigh (no max).
    const sol = catalogInfo(buildCatalog([m('gpt-6.1-sol')], NOW), () => undefined)[0].chat
    expect(coerceEffort('none', sol)).toEqual({
      value: 'low',
      changes: ['Reasoning effort: None (instant) → Low']
    })
    const gpt55 = catalogInfo(buildCatalog([m('gpt-5.5')], NOW), () => undefined)[0].chat
    expect(coerceEffort('max', gpt55).value).toBe('xhigh')
    const terra = catalogInfo(buildCatalog([m('gpt-6.1-terra')], NOW), () => undefined)[0].chat
    expect(coerceEffort('max', terra).changes).toEqual([])
    // Pro models: medium, high, xhigh only.
    const pro = catalogInfo(buildCatalog([m('gpt-5.5-pro')], NOW), () => undefined)[0].chat
    expect(coerceEffort('low', pro).value).toBe('medium')
    // A model with no effort setting at all.
    expect(coerceEffort('high', FAKECO_MODELS[0].chat).value).toBe('default')
  })
})
