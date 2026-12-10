// Nano Banana 3 (release 1.8.3): its row in the capability map, its prices,
// what the app sends for it, and the gate with its bound. Fake Gemini server
// only: no real API is ever called and nothing is charged.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync } from 'node:fs'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { costOf } from '../src/shared/pricing'
import { DEFAULT_IMAGE_MODEL, DEFAULT_SETTINGS } from '../src/shared/types'
import { coerceImageOptions } from '../src/shared/options'
import { pngAlpha, transparentShare } from '../src/main/edits/png'
import type { ImageOutcome } from '../src/main/providers/types'
import { modelInfo } from '../src/main/providers/gemini/capabilities'
import { boundImage, estimateImage, geminiPrices } from '../src/main/providers/gemini/prices'
import { runImages } from '../src/main/providers/gemini/interactions'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { startFakeGemini, FAKE_GEMINI_KEY } from '../tools/fake-gemini/server'
import { LIMITS_CHANGED } from '../src/main/chat/service'
import { chatHarness, OPENAI_CHAT, type ChatHarness } from './chat-harness'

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
    // 1K, 2K and 4K only (no 512 on this model; 8K not offered in 1.8.3).
    expect(extra('image_size').values).toEqual(['1K', '2K', '4K'])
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
    expect([at('1K'), at('2K'), at('4K')]).toEqual([1120, 1680, 3780])
    const one = costOf(estimateImage(NB3.model, o('1K'), 0, 1)!, prices, true)
    // 1,120 image tokens ($0.0336) + 1,000 thinking ($0.0075) + one input image ($0.00168).
    expect(one.unknown).toBe(false)
    expect(one.usd).toBeCloseTo(0.0336 + 0.0075 + 0.00168, 6)
  })

  it('the most it can cost: the whole 65,536-token output limit at the image price (about $1.97, any size)', () => {
    for (const size of ['1K', '4K']) {
      const bound = boundImage(NB3.model, o(size), 40, [])!
      expect(bound.find((l) => l.unit === 'image_output_token')?.quantity).toBe(65_536)
      expect(costOf(bound, prices, true).usd).toBeCloseTo(1.96608 + (40 + 16) * 1.5e-6, 9)
    }
  })

  it('the same rule for every Gemini image model (its output limit at its image price)', () => {
    const bounds: Record<string, number> = {
      'gemini-nano-banana-3': 1.96608,
      'gemini-nano-banana-2.1': 0.98304,
      'gemini-3.1-flash-lite-image': 0.12288,
      'gemini-3.1-flash-image': 1.96608,
      'gemini-3-pro-image': 3.93216,
      'gemini-2.5-flash-image': 0.98304
    }
    for (const [model, usd] of Object.entries(bounds)) {
      const lines = boundImage(model, o('1K'), 0, [])!
      const out = costOf(
        lines.filter((l) => l.unit === 'image_output_token'),
        prices,
        true
      )
      expect(out.usd).toBeCloseTo(usd, 9)
      // The image price is the higher output price, so text and thinking are covered too.
      const rate = (unit: string) =>
        prices.google.entries.find((e) => e.model === model && e.unit === unit)?.usd ?? NaN
      expect(rate('image_output_token')).toBeGreaterThanOrEqual(rate('output_token'))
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

  it('a $5 daily cap lets one request at a time through, each held at its bound until it settles', async () => {
    h = await chatHarness('nb3-cap', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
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
      // Held while it runs: the whole bound (~$1.97), not the estimate.
      h.gemini.hold()
      const { s } = await send(prompt)
      await vi.waitFor(() => {
        if (h!.spend.today().reserved < 1) throw new Error('not held yet')
      })
      expect(h.spend.today().reserved).toBeCloseTo(bound(prompt), 9)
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

  it('a $1 cap is below the bound: a hard stop, though the estimate is far under it', async () => {
    h = await chatHarness('nb3-cap-low', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    // The estimate (~$0.04) passes without asking; the bound (~$1.97) is
    // checked right before the request and stops it: nothing is sent,
    // nothing is charged or held.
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
    // The tool is refused; the chat's next round then meets the lowered
    // budget and waits for your OK (so the reply isn't idle).
    let t: ReplyTool | undefined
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
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(nb3Posts()).toHaveLength(1)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })
})

describe('no usage reported: the request settles at its full bound, once (never $0, never the estimate)', () => {
  it('the request says the usage is missing; it isn’t priced per image', async () => {
    const { out } = await run(NB3.model, { format: 'png' }, 'triplenousage')
    expect(out.results).toHaveLength(3)
    expect(out.usageMissing).toBe(true)
    expect(costOf(out.usage, prices, true).usd).toBe(0)
  })

  it('Direct, 3 images, cap off: the full bound (not the estimate), split across the 3', async () => {
    h = await chatHarness('nb3-no-usage-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.gemini.setScenario('triplenousage')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const done = images(a).filter((i) => i.status === 'done')
    expect(done).toHaveLength(3)
    const bound = costOf(
      boundImage(NB3.model, { count: 1, partialImages: 0, extras: {} }, 11, [])!,
      prices,
      true
    ).usd
    expect(h.spend.today().spent).toBeCloseTo(bound, 9)
    for (const i of done) expect(h.db.assets.get(i.assetId!)!.costUsd).toBeCloseTo(bound / 3, 9)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('the chat’s create_image, 3 images, cap off: the full bound (not the estimate), split', async () => {
    h = await chatHarness('nb3-no-usage-tool', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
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
    const costs = done.map((i) => h!.db.assets.get(i.assetId!)!.costUsd!)
    const total = costs.reduce((a, b) => a + b, 0)
    // The whole 65,536-token output at $30/M ($1.96608), plus the prompt's input.
    expect(total).toBeGreaterThan(1.96608)
    expect(total).toBeLessThan(1.968)
    for (const c of costs) expect(c).toBeCloseTo(total / 3, 9)
    expect(t.estimate!.usd).toBeLessThan(0.1)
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

  it('Direct: the bound held while it runs, then all 3 saved, the cost split, nothing left held', async () => {
    h = await chatHarness('nb3-triple-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    h.gemini.setScenario('triple')
    h.gemini.hold()
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    // Held at Google: what's held is the whole bound (~$1.97), which covers three images.
    await vi.waitFor(() => {
      if (h!.spend.today().reserved < 1) throw new Error('not held yet')
    })
    const bound = costOf(
      boundImage(NB3.model, { count: 1, partialImages: 0, extras: {} }, 11, [])!,
      prices,
      true
    ).usd
    expect(h.spend.today().reserved).toBeCloseTo(bound, 9)
    h.gemini.release()
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const done = images(a).filter((i) => i.status === 'done')
    expect(done).toHaveLength(3)
    const costs = done.map((i) => h!.db.assets.get(i.assetId!)!.costUsd!)
    const total = h.spend.today().spent
    expect(total).toBeGreaterThan(3 * 0.0336)
    for (const c of costs) expect(c).toBeCloseTo(total / 3, 9)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('the chat’s create_image: all 3 saved in the reply', async () => {
    h = await chatHarness('nb3-triple-tool')
    h.gemini.setScenario('triple')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    const done = images(a).filter((i) => i.status === 'done')
    expect(done).toHaveLength(3)
    expect(new Set(done.map((i) => i.assetId)).size).toBe(3)
  })
})

describe('the daily cap’s stop at Send says what it needs (1.8.3)', () => {
  const message =
    'Nano Banana 3 needs up to $1.97 of room under your daily cap ($0.96 left today). Nothing was sent or charged. Raise the cap in Settings → Billing & budget.'

  it('Direct: the reply says it, with the numbers', async () => {
    h = await chatHarness('nb3-room-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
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
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    h.spend.reserve('other', 0.04, { openai: 0.04 })
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    let t: ReplyTool | undefined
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
    expect(t!.note).toMatch(/^Nano Banana 3 needs up to \$1\.97 of room under your daily cap/)
    expect(h.gemini.bodies.filter((b) => b.model === NB3.model)).toHaveLength(0)
  })
})

describe('a paid image whose save fails is kept (nothing paid is lost)', () => {
  it('3 images, the 2nd save fails: all 3 kept (2 saved, 1 waiting in the pending folder)', async () => {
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
    expect(a.status).toBe('done')
    const done = images(a).filter((i) => i.status === 'done')
    expect(done).toHaveLength(3)
    expect(images(a).filter((i) => i.status === 'failed')).toHaveLength(0)
    const assets = done.map((i) => h!.db.assets.get(i.assetId!)!)
    expect(assets.filter((x) => x.pending)).toHaveLength(1)
    expect(done[1].waitingForLibrary).toBe(true)
    expect(existsSync(assets[1].path)).toBe(true)
  })
})

describe('a limit setting changed after the OK stops it right before the POST (1.8.3)', () => {
  /** The daily cap turned on (high enough to pass every check) once the job is written. */
  const capOnOnceWritten = (): void => {
    const begin = h!.jobs.begin.bind(h!.jobs)
    vi.spyOn(h!.jobs, 'begin').mockImplementation(async (j) => {
      const rec = await begin(j)
      if (j.op === 'image') h!.settings.spending.dailyCap = { enabled: true, usd: 100 }
      return rec
    })
  }

  it('Direct: the cap turned on mid-way: nothing held or sent, “Your limits changed”', async () => {
    h = await chatHarness('nb3-snapshot-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    capOnOnceWritten()
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error?.title).toBe(LIMITS_CHANGED)
    expect(h.gemini.bodies.filter((b) => b.model === NB3.model)).toHaveLength(0)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('the chat’s create_image: the same', async () => {
    h = await chatHarness('nb3-snapshot-tool', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    capOnOnceWritten()
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    let t: ReplyTool | undefined
    await vi.waitFor(
      async () => {
        t = (reply(await h!.messages(s.id))?.items ?? []).find(
          (i): i is ReplyTool => i.type === 'tool'
        )
        if (!t || t.status === 'running') throw new Error('not yet')
      },
      { timeout: 10_000 }
    )
    expect(JSON.stringify(t)).toMatch(/Your limits changed/)
    expect(h.gemini.bodies.filter((b) => b.model === NB3.model)).toHaveLength(0)
  })
})
