// Nano Banana 3 (release 1.8.3): its row in the capability map, its prices,
// what the app sends for it, and the gate with its bound. Fake Gemini server
// only: no real API is ever called and nothing is charged.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { costOf } from '../src/shared/pricing'
import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_PROVIDER_SPENDING,
  DEFAULT_SETTINGS
} from '../src/shared/types'
import { coerceImageOptions } from '../src/shared/options'
import { pngAlpha, transparentShare } from '../src/main/edits/png'
import type { ImageOutcome } from '../src/main/providers/types'
import { imageMaxOutput, modelInfo } from '../src/main/providers/gemini/capabilities'
import { boundImage, estimateImage, geminiPrices } from '../src/main/providers/gemini/prices'
import { runImages } from '../src/main/providers/gemini/interactions'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { startFakeGemini, FAKE_GEMINI_KEY } from '../tools/fake-gemini/server'
import { guardFetch } from '../src/main/core/net-guard'
import { CompatClient } from '../src/main/providers/compat/client'
import { CompatProvider } from '../src/main/providers/compat/provider'
import { EndpointStore } from '../src/main/services/endpoints'
import { fixtureEndpoint, FIXTURE_ENDPOINT_ID } from '../src/main/fixtures/endpoint'
import { startFakeCompat, type FakeCompat } from '../tools/fake-compat/server'
import { LIMITS_CHANGED, LIMITS_STOPPED } from '../src/main/chat/service'
import type { JobRecord } from '../src/main/chat/jobs'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  OPENAI_CHAT,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, until } from './until'

const NB3 = { provider: 'google', model: 'gemini-nano-banana-3' }

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const prices = { google: geminiPrices(new Date('2026-12-10T12:00:00')) }

describe('Nano Banana 3 in the capability map', () => {
  it('is offered when the key’s models list has it, with the options Google documents', async () => {
    h = await chatHarness('nb3-models')
    const m = h.registry
      .get('google')!
      .models()
      .find((x) => x.ref.model === NB3.model)!
    expect(m.label).toBe('Nano Banana 3')
    expect(m.image).toMatchObject({
      generate: true,
      edit: true,
      mask: false,
      maxInputImages: 14,
      maxCount: 1,
      formats: ['png', 'jpeg']
    })
    expect(m.image!.sizes.presets).toHaveLength(15) // auto + 14 ratios
    const extra = (id: string) => {
      const x = m.image!.extras.find((e) => e.id === id)!
      if (x.kind !== 'choice') throw new Error(`${id} isn’t a choice`)
      return { values: x.choices.map((c) => c.value), default: x.default }
    }
    // 1K, 2K, 4K and (1.10.0) 8K; no 512 on this model.
    expect(extra('image_size').values).toEqual(['1K', '2K', '4K', '8K'])
    expect(extra('image_size').default).toBe('1K')
    expect(extra('thinking_level').values).toEqual(['minimal', 'medium', 'high'])
    expect(extra('thinking_level').default).toBe('medium')
    // PNG is asked for by name, so the file type is known.
    expect(m.image!.unconfirmed).toBeUndefined()
    expect(m.priceHint).toBe('≈ $0.034 / image · 1K')
    // It doesn't take over: 2.1 keeps Google's "Default" badge, and the
    // app's default image model is still GPT Image 2.6 Sunburst.
    expect(m.recommended).toBeUndefined()
    expect(modelInfo('gemini-nano-banana-2.1', () => undefined)?.recommended).toBe(true)
    expect(DEFAULT_IMAGE_MODEL.model).toBe('gpt-image-2.6-sunburst')
    expect(DEFAULT_SETTINGS.generation.imageModel).toEqual(DEFAULT_IMAGE_MODEL)
  })

  it('Gemini 4 Argon stays offered (its requests route to Carbon; it isn’t shut down)', () => {
    expect(modelInfo('gemini-4-argon', () => undefined)?.shutdownDate).toBeUndefined()
  })
})

describe('Nano Banana 3 prices', () => {
  const o = (size: string) => ({ count: 1, partialImages: 0, extras: { image_size: size } })

  it('each size is billed as Google’s image tokens at $30/M; input $1.50, text and thinking $7.50', () => {
    const at = (size: string) =>
      estimateImage(NB3.model, o(size), 0, 0)!.find((l) => l.unit === 'image_output_token')
        ?.quantity
    expect([at('1K'), at('2K'), at('4K'), at('8K')]).toEqual([1120, 1680, 3780, 11340])
    const one = costOf(estimateImage(NB3.model, o('1K'), 0, 1)!, prices, true)
    // 1,120 image tokens ($0.0336) + 1,000 thinking ($0.0075) + one input image ($0.00168).
    expect(one.unknown).toBe(false)
    expect(one.usd).toBeCloseTo(0.0336 + 0.0075 + 0.00168, 6)
  })

  it('the most it can cost: one image and the whole 65,536-token output at the text and thinking price (about $0.53 at 1K)', () => {
    const bound = boundImage(NB3.model, o('1K'), 40, [])!
    expect(bound.find((l) => l.unit === 'image_output_token')?.quantity).toBe(1120)
    expect(bound.find((l) => l.unit === 'output_token')?.quantity).toBe(65_536)
    // $0.0336 + $0.49152 + the prompt's input ((40 + 16) × $1.50/M).
    expect(costOf(bound, prices, true).usd).toBeCloseTo(0.0336 + 0.49152 + 56 * 1.5e-6, 9)
  })

  it('every Gemini image model keeps the bound it had: one image at its size, its output limit as thinking and text', () => {
    for (const model of [
      'gemini-nano-banana-3',
      'gemini-nano-banana-2.1',
      'gemini-3.1-flash-lite-image',
      'gemini-3.1-flash-image',
      'gemini-3-pro-image',
      'gemini-2.5-flash-image'
    ]) {
      const bound = boundImage(model, o('1K'), 0, [])!
      const one = estimateImage(model, o('1K'), 0, 0)!.find(
        (l) => l.unit === 'image_output_token'
      )!.quantity
      expect(bound.find((l) => l.unit === 'image_output_token')?.quantity).toBe(one)
      expect(bound.find((l) => l.unit === 'output_token')?.quantity).toBe(imageMaxOutput(model))
    }
  })
})

/** One image request straight to the provider (fake server): what was sent, and what came back. */
const run = async (model: string, options: Record<string, unknown>, scenario = 'ok') => {
  const server = await startFakeGemini({ scenario })
  const c = new GeminiClient({
    base: server.base,
    fetcher: createFetcher(),
    streamFetcher: createStreamFetcher(),
    getKey: async () => FAKE_GEMINI_KEY
  })
  try {
    const out = await runImages(
      c,
      {
        model,
        prompt: 'a red apple',
        options: { count: 1, partialImages: 0, extras: {}, ...options },
        inputs: []
      },
      { signal: new AbortController().signal, onJob: async () => undefined }
    )
    return { body: server.bodies.at(-1)!, out }
  } finally {
    await server.close()
  }
}

describe('what is sent for Nano Banana 3', () => {
  it('PNG is asked for by name (else Google sends a JPEG); JPEG as before', async () => {
    const png = await run(NB3.model, {
      format: 'png',
      size: '3:2',
      extras: { image_size: '2K', thinking_level: 'high' }
    })
    expect(png.body).toMatchObject({ model: NB3.model, store: false })
    expect(png.body.response_format).toEqual({
      type: 'image',
      aspect_ratio: '3:2',
      image_size: '2K',
      mime_type: 'image/png'
    })
    expect(png.body.generation_config).toEqual({ thinking_level: 'high' })
    const first = png.out.results[0]
    expect(first.kind === 'bytes' && first.image.mime).toBe('image/png')
    const jpeg = await run(NB3.model, { format: 'jpeg' })
    expect(jpeg.body.response_format).toEqual({ type: 'image', mime_type: 'image/jpeg' })
  })

  it('other Gemini image models are sent exactly as before (no PNG by name)', async () => {
    const { body } = await run('gemini-nano-banana-2.1', {
      format: 'png',
      size: '1:1',
      extras: { image_size: '1K' }
    })
    expect(body.response_format).toEqual({ type: 'image', aspect_ratio: '1:1', image_size: '1K' })
  })
})

describe('the gate with Nano Banana 3’s bound', () => {
  const send = async (prompt: string) => {
    const s = h!.chat.createSession()
    const m = await h!.chat.send(
      s.id,
      h!.draft(prompt, {
        mode: 'direct',
        imageModel: NB3,
        image: { ...h!.draft('').image, size: '1:1', quality: '', format: 'png', count: 1 }
      })
    )
    return { s, m }
  }

  it('a $1 daily cap lets one request at a time through, each held at its bound (~$0.53) until it settles', async () => {
    h = await chatHarness('nb3-cap', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    const bound = (prompt: string) =>
      costOf(
        boundImage(
          NB3.model,
          { count: 1, partialImages: 0, extras: {} },
          Buffer.byteLength(prompt),
          []
        )!,
        prices,
        true
      ).usd
    for (const prompt of ['a red apple', 'a green pear']) {
      // Held while it runs: the bound (~$0.53), not the estimate (~$0.04).
      h.gemini.hold()
      const { s } = await send(prompt)
      await until(
        'h!.spend.today().reserved < 0.5 → false',
        () => {
          if (h!.spend.today().reserved < 0.5) throw new Error('not held yet')
        },
        harnessChanged(h!)
      )
      expect(h.spend.today().reserved).toBeCloseTo(bound(prompt), 9)
      expect(bound(prompt)).toBeLessThan(0.53)
      h.gemini.release()
      const a = reply(await h.idle(s.id))
      expect(a.status).toBe('done')
      expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
      // The hold is replaced by what the fake reported; nothing stays held.
      expect(h.spend.today().reserved).toBeCloseTo(0, 9)
    }
    expect(h.gemini.bodies.filter((b) => b.model === NB3.model)).toHaveLength(2)
    expect(h.spend.today().spent).toBeLessThan(0.1)
  })

  it('a $0.50 cap is below the bound: a hard stop, though the estimate is far under it', async () => {
    h = await chatHarness('nb3-cap-low', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 0.5 } }
    })
    // The estimate (~$0.04) passes without asking; the bound (~$0.53) is
    // checked before the request and stops it: nothing is sent, nothing is
    // charged or held.
    const { s } = await send('a red apple')
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error).toMatchObject({ kind: 'spend_limit', title: 'Daily cap reached' })
    expect(h.gemini.bodies.filter((b) => b.model === NB3.model)).toHaveLength(0)
    expect(h.spend.today().spent).toBe(0)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })
})

describe('Transparent background (Nano Banana 3 only)', () => {
  const caps = (id: string) => modelInfo(id, () => undefined)!.image!

  it('Nano Banana 3 offers Background → Transparent, PNG only; the others don’t', () => {
    expect(caps(NB3.model)).toMatchObject({
      backgrounds: ['auto', 'transparent'],
      alphaFormats: ['png']
    })
    for (const id of ['gemini-nano-banana-2.1', 'gemini-3-pro-image'])
      expect(caps(id).backgrounds).toEqual(['auto'])
  })

  it('Transparent sends `background` with PNG; Auto sends nothing', async () => {
    const t = await run(NB3.model, { format: 'png', background: 'transparent' })
    expect(t.body.response_format).toEqual({
      type: 'image',
      mime_type: 'image/png',
      background: 'transparent'
    })
    const auto = await run(NB3.model, { format: 'png', background: 'auto' })
    expect(auto.body.response_format).toEqual({ type: 'image', mime_type: 'image/png' })
    // What comes back is checked by its pixels: some are clear only when asked for.
    const clear = async (o: ImageOutcome) => {
      const r = o.results[0]
      if (r.kind !== 'bytes') throw new Error('no bytes')
      return transparentShare((await pngAlpha(r.image.bytes)).alpha)
    }
    expect(await clear(t.out)).toBeGreaterThan(0)
    expect(await clear(auto.out)).toBe(0)
  })

  it('never with JPEG (Google refuses it), and never to a model that doesn’t make it', async () => {
    // The options turn Transparent with JPEG into Auto, and say so.
    const { value, changes } = coerceImageOptions(
      { ...DEFAULT_SETTINGS.generation, format: 'jpeg', background: 'transparent' },
      caps(NB3.model),
      'Nano Banana 3'
    )
    expect(value.background).toBe('auto')
    expect(changes.join(' ')).toMatch(/Background/)
    // And the request itself never pairs them, nor sends it to another model.
    const jpeg = await run(NB3.model, { format: 'jpeg', background: 'transparent' })
    expect(jpeg.body.response_format).toEqual({ type: 'image', mime_type: 'image/jpeg' })
    const other = await run('gemini-nano-banana-2.1', { format: 'png', background: 'transparent' })
    expect(other.body.response_format).toEqual({ type: 'image' })
  })

  it('Remove background works with Nano Banana 3: a transparent PNG edit', async () => {
    h = await chatHarness('nb3-remove-background')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const id = images(reply(await h.idle(s.id)))[0].assetId!
    const base = { ...(await h.chat.defaults(s.id)), imageModel: NB3 }
    await h.chat.runAction(s.id, base, { kind: 'background', sourceId: id })
    const a = reply(await h.idle(s.id))
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    const body = h.gemini.bodies.at(-1)!
    expect(body.response_format).toMatchObject({
      mime_type: 'image/png',
      background: 'transparent'
    })
    // The image to edit went with it.
    const input = body.input as { content: { type: string }[] }[]
    expect(input[0].content.filter((c) => c.type === 'image')).toHaveLength(1)
  })
})

describe('the final spending check is the last step before the POST (Gemini images)', () => {
  /** A hard-stop overall budget far below this request, set once its job is written down (after your OK). */
  const lowerOnceWritten = (): void => {
    const begin = h!.jobs.begin.bind(h!.jobs)
    vi.spyOn(h!.jobs, 'begin').mockImplementation(async (j) => {
      const rec = await begin(j)
      if (j.op === 'image')
        h!.settings.spending.overall = { enabled: true, usd: 0.001, hardStop: true }
      return rec
    })
  }
  const nb3Posts = () => h!.gemini.bodies.filter((b) => b.model === NB3.model)

  it('Direct: a budget lowered after the job is written: nothing held or sent, “Your limits changed”', async () => {
    h = await chatHarness('nb3-limits-direct')
    lowerOnceWritten()
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error?.title).toBe(LIMITS_CHANGED)
    expect(a.charged).toBe('no')
    expect(nb3Posts()).toHaveLength(0)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
    expect(h.spend.today().spent).toBe(0)
  })

  it('the chat’s create_image tool: the same check, nothing held or sent', async () => {
    h = await chatHarness('nb3-limits-tool')
    lowerOnceWritten()
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    // The tool is refused, and the reply ends there (1.8.3: no further step).
    let t: ReplyTool | undefined
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const a = reply(await h!.messages(s.id))
        t = (a?.items ?? []).find((i): i is ReplyTool => i.type === 'tool')
        if (!t || t.status === 'running' || t.status === 'waiting') throw new Error('not yet')
      },
      { timeout: 10_000 }
    )
    t = t!
    expect(t.name).toBe('create_image')
    expect(t.status).not.toBe('done')
    expect(JSON.stringify(t)).toMatch(/Your limits changed/)
    expect(nb3Posts()).toHaveLength(0)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('unchanged limits: it goes, held at its bound under the cap until it settles', async () => {
    h = await chatHarness('nb3-limits-same', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(nb3Posts()).toHaveLength(1)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })
})

/**
 * What was held for the image job, as written in the journal before it was
 * sent. Google's prices are then raised (your own prices, 10×), so a cost
 * worked out again after that would differ from it.
 */
const heldOnceWritten = (): { hold: number | undefined } => {
  const seen: { hold: number | undefined } = { hold: undefined }
  const begin = h!.jobs.begin.bind(h!.jobs)
  vi.spyOn(h!.jobs, 'begin').mockImplementation(async (j) => {
    const rec: JobRecord = await begin(j)
    if (j.op === 'image') {
      seen.hold = rec.hold
      h!.registry.setPriceOverrides((id) =>
        id === 'google'
          ? [
              { model: NB3.model, unit: 'image_output_token', usd: 300 },
              { model: NB3.model, unit: 'output_token', usd: 75 },
              { model: NB3.model, unit: 'image_text_input_token', usd: 15 }
            ]
          : undefined
      )
    }
    return rec
  })
  return seen
}

describe('no usage reported: the request settles at exactly what was held for it, once (1.8.3)', () => {
  it('the request says the usage is missing; it isn’t priced per image', async () => {
    const { out } = await run(NB3.model, { format: 'png' }, 'triplenousage')
    expect(out.results).toHaveLength(3)
    expect(out.usageMissing).toBe(true)
    expect(costOf(out.usage, prices, true).usd).toBe(0)
  })

  it('Direct, cap off: the hold written before it was sent (its estimate), split across the 3 images', async () => {
    h = await chatHarness('nb3-no-usage-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    const seen = heldOnceWritten()
    h.gemini.setScenario('triplenousage')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const done = images(a).filter((i) => i.status === 'done')
    expect(done).toHaveLength(3)
    // The estimate (~$0.04) was held; with the cap off that's what it settles at.
    const hold = seen.hold!
    expect(hold).toBeGreaterThan(0.03)
    expect(hold).toBeLessThan(0.1)
    expect(h.spend.today().spent).toBeCloseTo(hold, 12)
    for (const i of done) expect(h.db.assets.get(i.assetId!)!.costUsd).toBeCloseTo(hold / 3, 12)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('Direct, cap on: the hold written before it was sent (its bound, ~$0.53), split', async () => {
    h = await chatHarness('nb3-no-usage-direct-cap', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    const seen = heldOnceWritten()
    h.gemini.setScenario('triplenousage')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    const done = images(a).filter((i) => i.status === 'done')
    expect(done).toHaveLength(3)
    const bound = costOf(
      boundImage(NB3.model, { count: 1, partialImages: 0, extras: {} }, 11, [])!,
      prices,
      true
    ).usd
    expect(seen.hold).toBeCloseTo(bound, 12)
    expect(h.spend.today().spent).toBeCloseTo(bound, 12)
    for (const i of done) expect(h.db.assets.get(i.assetId!)!.costUsd).toBeCloseTo(bound / 3, 12)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('the chat’s create_image, cap off: the call’s hold written before it was sent, split', async () => {
    h = await chatHarness('nb3-no-usage-tool', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    const seen = heldOnceWritten()
    h.gemini.setScenario('triplenousage')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    const t = (a.items ?? []).find((i): i is ReplyTool => i.type === 'tool')!
    const done = images(a).filter((i) => i.status === 'done')
    expect(done).toHaveLength(3)
    const hold = seen.hold!
    expect(hold).toBeLessThan(0.1)
    expect(hold).toBeCloseTo(t.estimate!.usd, 12)
    const costs = done.map((i) => h!.db.assets.get(i.assetId!)!.costUsd!)
    expect(costs.reduce((x, y) => x + y, 0)).toBeCloseTo(hold, 12)
    for (const c of costs) expect(c).toBeCloseTo(hold / 3, 12)
    // The call itself is counted once, at that hold (the chat's rounds are OpenAI's).
    expect(h.spend.spentIn({ start: 0, end: Date.now() + 60_000 }, 'google')).toBeCloseTo(hold, 12)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })
})

describe('every image in a Google reply is saved (nothing paid is lost)', () => {
  it('the request returns all of them, in order, each billed', async () => {
    const { out } = await run(NB3.model, { format: 'png' }, 'triple')
    expect(out.results).toHaveLength(3)
    const bytes = out.results.map((r) =>
      r.kind === 'bytes' ? Buffer.from(r.image.bytes).toString('base64') : ''
    )
    expect(new Set(bytes).size).toBe(3)
    expect(out.usage.find((l) => l.unit === 'image_output_token')?.quantity).toBe(3 * 1120)
  })

  it('Direct: each goes through the usual image save once, in Google’s order; the cost split; nothing left held', async () => {
    // What Google's reply holds, in its order (the fake makes the same pictures for the same request).
    const sent = (await run(NB3.model, { format: 'png' }, 'triple')).out.results.map((r) =>
      r.kind === 'bytes' ? createHash('sha256').update(r.image.bytes).digest('hex') : ''
    )
    h = await chatHarness('nb3-triple-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    h.gemini.setScenario('triple')
    const save = vi.spyOn(h.images, 'save')
    h.gemini.hold()
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    // Held at Google: the bound (~$0.53).
    await until(
      'h!.spend.today().reserved < 0.5 → false',
      () => {
        if (h!.spend.today().reserved < 0.5) throw new Error('not held yet')
      },
      harnessChanged(h!)
    )
    h.gemini.release()
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const done = images(a).filter((i) => i.status === 'done')
    expect(done.map((i) => i.key)).toEqual(['direct#0', 'direct#1', 'direct#2'])
    // The same save a single image uses, once per image, in order.
    expect(save).toHaveBeenCalledTimes(3)
    expect(save.mock.calls.map(([img]) => img.n)).toEqual([1, 2, 3])
    expect(done.map((i) => h!.db.assets.get(i.assetId!)!.sha256)).toEqual(sent)
    const costs = done.map((i) => h!.db.assets.get(i.assetId!)!.costUsd!)
    const total = h.spend.today().spent
    expect(total).toBeGreaterThan(3 * 0.0336)
    for (const c of costs) expect(c).toBeCloseTo(total / 3, 12)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('the chat’s create_image: all 3 saved in the reply, once each, the cost split', async () => {
    h = await chatHarness('nb3-triple-tool')
    h.gemini.setScenario('triple')
    const save = vi.spyOn(h.images, 'save')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    const done = images(a).filter((i) => i.status === 'done')
    expect(done).toHaveLength(3)
    expect(new Set(done.map((i) => i.assetId)).size).toBe(3)
    expect(save).toHaveBeenCalledTimes(3)
    const costs = done.map((i) => h!.db.assets.get(i.assetId!)!.costUsd!)
    for (const c of costs) expect(c).toBeCloseTo(costs[0], 12)
    expect(costs[0]).toBeGreaterThan(0)
  })

  it('a save that fails is marked failed, as for any image (no other fallback); the others are saved', async () => {
    h = await chatHarness('nb3-save-fails')
    h.gemini.setScenario('triple')
    const save = h.images.save.bind(h.images)
    let calls = 0
    vi.spyOn(h.images, 'save').mockImplementation(async (img) => {
      if (++calls === 2) throw new Error('disk busy')
      return save(img)
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    expect(images(a).map((i) => i.status)).toEqual(['done', 'failed', 'done'])
    expect(images(a)[1].assetId).toBeUndefined()
    // Nothing else kept it: only the two saved images are in the library's records.
    const mine = h.db.assets.list().filter((x) => x.messageId === a.id)
    expect(mine).toHaveLength(2)
    expect(mine.filter((x) => x.pending)).toHaveLength(0)
  })
})

describe('the daily cap’s stop at Send says what it needs (1.8.3)', () => {
  const message =
    'Nano Banana 3 needs up to $0.53 of room under your daily cap ($0.46 left today). Nothing was sent or charged. Raise the cap in Settings → Billing & budget.'

  it('Direct: the reply says it, with the numbers', async () => {
    h = await chatHarness('nb3-room-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 0.5 } }
    })
    h.spend.reserve('other', 0.04, { openai: 0.04 })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error).toMatchObject({ kind: 'spend_limit', title: 'Daily cap reached', message })
    expect(h.gemini.bodies.filter((b) => b.model === NB3.model)).toHaveLength(0)
  })

  it('the chat’s create_image: its card says it', async () => {
    h = await chatHarness('nb3-room-tool', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 0.5 } }
    })
    h.spend.reserve('other', 0.04, { openai: 0.04 })
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    let t: ReplyTool | undefined
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        t = (reply(await h!.messages(s.id))?.items ?? []).find(
          (i): i is ReplyTool => i.type === 'tool'
        )
        if (!t || t.status === 'running') throw new Error('not yet')
      },
      { timeout: 10_000 }
    )
    expect(t!.status).toBe('refused')
    expect(t!.note).toMatch(/^Nano Banana 3 needs up to \$0\.53 of room under your daily cap \(\$/)
    expect(h.gemini.bodies.filter((b) => b.model === NB3.model)).toHaveLength(0)
  })
})

describe('a limit setting changed after the OK stops it right before the POST (1.8.3)', () => {
  /** A limit setting changed once the image job is written (after the OK, before the POST). */
  const onceWritten = (change: () => void): void => {
    const begin = h!.jobs.begin.bind(h!.jobs)
    vi.spyOn(h!.jobs, 'begin').mockImplementation(async (j) => {
      const rec = await begin(j)
      if (j.op === 'image') change()
      return rec
    })
  }
  /** The daily cap turned on (high enough to pass every check). */
  const capOn = (): void => {
    h!.settings.spending.dailyCap = { enabled: true, usd: 100 }
  }
  /** The per-request "ask above" threshold lowered, still far above the estimate (so the gate alone wouldn't ask). */
  const askAbove = (): void => {
    h!.settings.spending.askAboveUsd = 50
  }
  const toolCard = async (sid: string): Promise<ReplyTool> => {
    let t: ReplyTool | undefined
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        t = (reply(await h!.messages(sid))?.items ?? []).find(
          (i): i is ReplyTool => i.type === 'tool'
        )
        if (!t || t.status === 'running') throw new Error('not yet')
      },
      { timeout: 10_000 }
    )
    return t!
  }

  for (const [what, change] of [
    ['the cap turned on', capOn],
    ['the ask-above threshold changed', askAbove]
  ] as const) {
    it(`Direct: ${what} mid-way: nothing held or sent, “Your limits changed”`, async () => {
      h = await chatHarness('nb3-snapshot-direct', {
        spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
      })
      onceWritten(change)
      const s = h.chat.createSession()
      await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
      const a = reply(await h.idle(s.id))
      expect(a.status).toBe('failed')
      expect(a.error?.title).toBe(LIMITS_CHANGED)
      expect(a.charged).toBe('no')
      expect(h.gemini.bodies.filter((b) => b.model === NB3.model)).toHaveLength(0)
      expect(h.spend.today().reserved).toBeCloseTo(0, 9)
      expect(h.spend.today().spent).toBe(0)
    })

    it(`the chat’s create_image: ${what} mid-way: the same`, async () => {
      h = await chatHarness('nb3-snapshot-tool', {
        spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
      })
      onceWritten(change)
      const s = h.chat.createSession()
      await h.chat.send(
        s.id,
        h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
      )
      const t = await toolCard(s.id)
      expect(JSON.stringify(t)).toMatch(/Your limits changed/)
      expect(h.gemini.bodies.filter((b) => b.model === NB3.model)).toHaveLength(0)
    })
  }
})

describe('once the final check refuses a tool’s send, the reply ends (1.8.3)', () => {
  /** A limit setting changed once a job of this kind is written (after the OK, before the POST). */
  const onceWritten = (op: string, change: () => void): void => {
    const begin = h!.jobs.begin.bind(h!.jobs)
    vi.spyOn(h!.jobs, 'begin').mockImplementation(async (j) => {
      const rec = await begin(j)
      if (j.op === op) change()
      return rec
    })
  }
  const toolCards = (m: Message): ReplyTool[] =>
    (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
  const chatRounds = () =>
    h!.fake.calls.filter((c) => c.method === 'POST' && c.path === '/v1/responses').length
  const nb3Posts = () => h!.gemini.bodies.filter((b) => b.model === NB3.model)
  /** "Ask before sending above" raised from $100 to $500: the new settings wouldn't ask. */
  const raiseAskAbove = (): void => {
    h!.settings.spending.askAboveUsd = 500
  }

  it('the chat model asking again in a later step: no further step, nothing sent; a new message goes through the gate', async () => {
    h = await chatHarness('nb3-refused-retry', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    onceWritten('image', raiseAskAbove)
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple, retry', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices).toContain(LIMITS_STOPPED)
    const cards = toolCards(a)
    expect(cards).toHaveLength(1)
    expect(cards[0].error?.title).toBe(LIMITS_CHANGED)
    // The model never got the step in which it would have asked again.
    expect(chatRounds()).toBe(1)
    expect(nb3Posts()).toHaveLength(0)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
    // A new message is a new request: its own gate and OK, then it's sent.
    await h.chat.send(
      s.id,
      h.draft('Create an image of a green pear', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const b = reply(await h.idle(s.id))
    expect(images(b).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(nb3Posts()).toHaveLength(1)
  })

  it('a second image call in the same step isn’t run', async () => {
    h = await chatHarness('nb3-refused-pair', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    onceWritten('image', raiseAskAbove)
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple, pair', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    const cards = toolCards(a)
    expect(cards.map((c) => c.name)).toEqual(['create_image', 'create_image'])
    expect(cards[0].error?.title).toBe(LIMITS_CHANGED)
    expect(cards[1].status).toBe('refused')
    expect(cards[1].note).toMatch(/^Not run: your spending limits stopped a request in this reply/)
    expect(a.notices).toContain(LIMITS_STOPPED)
    expect(chatRounds()).toBe(1)
    expect(nb3Posts()).toHaveLength(0)
  })

  it('the daily cap’s room taken by another chat meanwhile: the reply ends the same way', async () => {
    h = await chatHarness('nb3-refused-cap', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    // Another chat holds $0.90 once this image is written down: the ~$0.53
    // bound no longer fits when it's claimed again right before the POST.
    onceWritten('image', () => h!.spend.reserve('other', 0.9, { openai: 0.9 }))
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    const cards = toolCards(a)
    expect(cards).toHaveLength(1)
    expect(cards[0].error?.title).toBe('Daily cap reached')
    expect(a.notices).toContain(LIMITS_STOPPED)
    expect(chatRounds()).toBe(1)
    expect(nb3Posts()).toHaveLength(0)
  })

  it('create_video: a chat model that asks for the clip again gets no further step', async () => {
    h = await chatHarness('nb3-refused-video')
    // A Gemini chat model that asks for the video again after each answer.
    h.gemini.setScenario('again')
    onceWritten('video', () => {
      h!.settings.spending.overall = { enabled: true, usd: 0.05, hardStop: true }
    })
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('make a video of the sea', {
        chatModel: GEMINI_CHAT,
        videoModel: GEMINI_VIDEO,
        video: { duration: 4, resolution: '360p', aspectRatio: '16:9' }
      })
    )
    // Every clip asks first: OK it.
    let a: Message | undefined
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        a = reply(await h!.messages(s.id))
        const c = a && toolCards(a)[0]
        if (c?.status !== 'waiting') throw new Error('not waiting yet')
      },
      { timeout: 10_000, interval: 20 }
    )
    await h.chat.confirm(s.id, a!.id, toolCards(a!)[0].key, true)
    const done = reply(await h.idle(s.id))
    expect(done.status).toBe('done')
    expect(done.notices).toContain(LIMITS_STOPPED)
    const cards = toolCards(done)
    expect(cards).toHaveLength(1)
    expect(cards[0].error?.title).toBe(LIMITS_CHANGED)
    expect(h.gemini.bodies.filter((b) => String(b.model).startsWith('gemini-omni'))).toHaveLength(0)
  })
})

describe('after a refused send, the next message in the same chat goes through (1.8.3)', () => {
  type Step = Record<string, unknown>
  /** "Ask before sending above" raised once the image is written down: the final check refuses it. */
  const refuseOnceWritten = (): void => {
    const begin = h!.jobs.begin.bind(h!.jobs)
    vi.spyOn(h!.jobs, 'begin').mockImplementation(async (j) => {
      const rec = await begin(j)
      if (j.op === 'image') h!.settings.spending.askAboveUsd = 500
      return rec
    })
  }
  const toolCards = (m: Message): ReplyTool[] =>
    (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
  const nb3Posts = () => h!.gemini.bodies.filter((b) => b.model === NB3.model)
  /** Every call in a Gemini input has its function_result (the fake refuses one that hasn't). */
  const unpairedGemini = (input: Step[]): string[] => {
    const done = new Set(input.filter((x) => x.type === 'function_result').map((x) => x.call_id))
    return input
      .filter((x) => x.type === 'function_call' && !done.has(x.id))
      .map((x) => String(x.id))
  }
  /** A refusal, then a plain message in the same chat: returns both replies. */
  const refuseThenNext = async (
    chatModel: { provider: string; model: string },
    ask: string
  ): Promise<{ first: Message; next: Message }> => {
    refuseOnceWritten()
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft(ask, { chatModel, imageModel: NB3 }))
    const first = reply(await h!.idle(s.id))
    expect(first.notices).toContain(LIMITS_STOPPED)
    await h!.chat.send(s.id, h!.draft('thanks, that is all', { chatModel, imageModel: NB3 }))
    const next = reply(await h!.idle(s.id))
    expect(next.id).not.toBe(first.id)
    expect(next.status).toBe('done')
    expect(nb3Posts()).toHaveLength(0)
    return { first, next }
  }
  const geminiChats = () => h!.gemini.bodies.filter((b) => b.model === GEMINI_CHAT.model)

  it('Gemini: the refused call goes back with its refusal as its result', async () => {
    h = await chatHarness('nb3-next-gemini')
    const { first } = await refuseThenNext(GEMINI_CHAT, 'make a picture of a red apple')
    // The reply's text keeps it in the history, with the model's own steps.
    expect(first.text).toMatch(/On it/)
    const [card] = toolCards(first)
    expect(card.error?.title).toBe(LIMITS_CHANGED)
    const input = geminiChats().at(-1)!.input as Step[]
    expect(input.some((x) => x.type === 'function_call' && x.id === card.key)).toBe(true)
    expect(unpairedGemini(input)).toEqual([])
    const result = input.find((x) => x.type === 'function_result' && x.call_id === card.key)
    expect(JSON.stringify(result)).toMatch(/Your limits changed/)
  })

  it('Gemini, two calls in one step: both go back with their refusals', async () => {
    h = await chatHarness('nb3-next-gemini-pair')
    const { first } = await refuseThenNext(GEMINI_CHAT, 'make a picture of a red apple, pair')
    const cards = toolCards(first)
    expect(cards).toHaveLength(2)
    expect(cards[1].status).toBe('refused')
    const input = geminiChats().at(-1)!.input as Step[]
    expect(unpairedGemini(input)).toEqual([])
    const second = input.find((x) => x.type === 'function_result' && x.call_id === cards[1].key)
    expect(JSON.stringify(second)).toMatch(/spending limits stopped a request in this reply/)
  })

  it('OpenAI: the next request has no call without its output', async () => {
    h = await chatHarness('nb3-next-openai')
    await refuseThenNext(OPENAI_CHAT, 'Create an image of a red apple')
    const input = h.fake.responses.bodies.filter((b) => b.path === '/v1/responses').at(-1)!.body
      .input as Step[]
    const outputs = new Set(
      input.filter((x) => x.type === 'function_call_output').map((x) => x.call_id)
    )
    expect(input.filter((x) => x.type === 'function_call' && !outputs.has(x.call_id))).toEqual([])
  })

  it('a custom endpoint: the next request has no tool call without its result', async () => {
    h = await chatHarness('nb3-next-custom', {
      spending: {
        askAboveUsd: 100,
        providers: {
          [FIXTURE_ENDPOINT_ID]: {
            ...DEFAULT_PROVIDER_SPENDING,
            credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, monthlyUsd: 1_000_000 }
          }
        }
      }
    })
    const fc: FakeCompat = await startFakeCompat()
    try {
      const store = new EndpointStore(join(h.dataDir, 'endpoints.json'), [h.dataDir], true)
      await store.load()
      await store.seedFixture(fixtureEndpoint(fc.base))
      const guarded = guardFetch(fetch, () => h!.policy)
      h.policy.userBases = () => store.bases()
      h.registry.add(
        new CompatProvider({
          endpoint: () => store.get(FIXTURE_ENDPOINT_ID)!,
          client: new CompatClient({
            base: store.get(FIXTURE_ENDPOINT_ID)!.base,
            name: () => store.get(FIXTURE_ENDPOINT_ID)!.name,
            fetcher: createFetcher(guarded),
            streamFetcher: createStreamFetcher(guarded),
            getKey: async () => 'fake-compat-ok-0123456789',
            keyOptional: true
          }),
          keySaved: () => true,
          live: () => store.live(FIXTURE_ENDPOINT_ID),
          grants: h.grants
        })
      )
      const custom = { provider: FIXTURE_ENDPOINT_ID, model: 'fake-chat-mini' }
      const { first } = await refuseThenNext(custom, 'Draw a red apple')
      expect(toolCards(first)[0].error?.title).toBe(LIMITS_CHANGED)
      const messages = fc.calls.filter((c) => c.path === '/v1/chat/completions').at(-1)!.body!
        .messages as { role: string; tool_calls?: { id: string }[]; tool_call_id?: string }[]
      const answered = new Set(messages.filter((m) => m.role === 'tool').map((m) => m.tool_call_id))
      const calls = messages.flatMap((m) => m.tool_calls ?? []).map((c) => c.id)
      expect(calls.filter((id) => !answered.has(id))).toEqual([])
    } finally {
      await h.close()
      h = undefined
      await fc.close()
    }
  })
})

describe('a Gemini reply cut short after its tools: the next message goes through (1.8.3)', () => {
  type Step = Record<string, unknown>
  const draft = (text: string) =>
    h!.draft(text, { chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE })
  /** The last Gemini chat request's input: every function_call needs its function_result (the fake refuses one that hasn't). */
  const lastInput = (): Step[] =>
    h!.gemini.bodies.filter((b) => b.model === GEMINI_CHAT.model).at(-1)!.input as Step[]
  const unpaired = (input: Step[]): string[] => {
    const done = new Set(input.filter((x) => x.type === 'function_result').map((x) => x.call_id))
    return input
      .filter((x) => x.type === 'function_call' && !done.has(x.id))
      .map((x) => String(x.id))
  }

  it('the tool-step limit: the call goes back with its result', async () => {
    h = await chatHarness('gemini-next-max-rounds', {}, { maxToolRounds: 1 })
    const s = h.chat.createSession()
    await h.chat.send(s.id, draft('make a picture of a red apple'))
    const first = reply(await h.idle(s.id))
    expect(first.notices?.join(' ')).toMatch(
      /kept calling tools, so the app stopped it after 1 round/
    )
    // Its text keeps it in the history, with the model's own steps.
    expect(first.text).toMatch(/On it/)
    expect(images(first).filter((i) => i.status === 'done')).toHaveLength(1)
    await h.chat.send(s.id, draft('thanks, that is all'))
    const next = reply(await h.idle(s.id))
    expect(next.id).not.toBe(first.id)
    expect(next.status).toBe('done')
    const input = lastInput()
    expect(input.some((x) => x.type === 'function_call')).toBe(true)
    expect(unpaired(input)).toEqual([])
  })

  it('“Send now” during a tool step: the call goes back with its result', async () => {
    h = await chatHarness('gemini-next-steer')
    // The image waits until the message to send now is in.
    const ops = h.registry.get('google')!.image!
    const run = ops.run.bind(ops)
    let release!: () => void
    let started!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const begun = new Promise<void>((r) => (started = r))
    vi.spyOn(ops, 'run').mockImplementation(async (req, ctx) => {
      started()
      await gate
      return run(req, ctx)
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, draft('make a picture of a red apple'))
    await begun
    await h.chat.send(s.id, { ...draft('thanks, that is all'), steer: true })
    release()
    const ms = await h.idle(s.id, 30_000)
    const [first, next] = ms.filter((m) => m.role === 'assistant')
    expect(first.notices?.join(' ')).toMatch(/between steps, to read your new message/)
    expect(first.text).toMatch(/On it/)
    expect(next.status).toBe('done')
    const input = lastInput()
    expect(input.some((x) => x.type === 'function_call')).toBe(true)
    expect(unpaired(input)).toEqual([])
  })
})
