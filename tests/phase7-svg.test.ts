// Phase 7: SVG output is saved cleaned (the fake's SVG carries a script and
// a handler on purpose), the author model's tokens (svg_usage) are counted,
// and svg.model is sent only when an author is picked. The images are
// served with a sandbox CSP (see phone-server.test.ts for the phone).
// Fake servers only.

import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage } from '../src/shared/chat'
import { requestBody, svgUsage } from '../src/main/providers/openai/images'
import { boundImage, estimateImage } from '../src/main/providers/openai/prices'
import { buildCatalog } from '../src/main/providers/openai/catalog'
import { catalogInfo } from '../src/main/providers/openai/model-info'
import type { ImageOptions } from '../src/main/providers/types'
import { chatHarness, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const FLARE = { provider: 'openai', model: 'gpt-image-2.6-flare' }
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const imageBodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path.startsWith('/v1/images/')).map((b) => b.body)
const svgImage = (x: ChatHarness, author = 'default') => ({
  ...x.draft('').image,
  size: '1024x1024',
  quality: 'low',
  format: 'svg',
  count: 1,
  extras: { moderation: 'auto', svgModel: author }
})
const opts = (o: Partial<ImageOptions>): ImageOptions => ({
  count: 1,
  partialImages: 0,
  extras: {},
  size: '1024x1024',
  quality: 'low',
  ...o
})

describe('the SVG author (svg.model)', () => {
  it('is a 2.6 option shown only with SVG, offered from the chat models', () => {
    const m = (n: string) => ({ id: n, created: 0, owned_by: 'system' })
    const info = catalogInfo(
      buildCatalog([m('gpt-image-2.6-flare'), m('gpt-6.2-sol')] as never, new Date()),
      () => undefined
    )
    const spec = info
      .find((x) => x.ref.model === 'gpt-image-2.6-flare')!
      .image!.extras.find((x) => x.id === 'svgModel')!
    expect(spec).toMatchObject({ kind: 'choice', default: 'default', when: { format: ['svg'] } })
    expect(spec.kind === 'choice' && spec.choices.map((c) => c.value)).toEqual([
      'default',
      'gpt-6.2-sol'
    ])
  })

  it('sent only when one is picked, and only with SVG', async () => {
    const body = async (o: Partial<ImageOptions>) =>
      (
        await requestBody({
          model: 'gpt-image-2.6-flare',
          prompt: 'logo',
          inputs: [],
          options: opts(o)
        } as never)
      ).body
    expect((await body({ format: 'svg', extras: { svgModel: 'default' } })).svg).toBeUndefined()
    expect((await body({ format: 'svg', extras: { svgModel: 'gpt-6.2-sol' } })).svg).toEqual({
      model: 'gpt-6.2-sol'
    })
    expect((await body({ format: 'png', extras: { svgModel: 'gpt-6.2-sol' } })).svg).toBeUndefined()
  })
})

describe('SVG cost: the author’s tokens count', () => {
  it('svg_usage becomes the author model’s token lines', () => {
    expect(
      svgUsage({ model: 'gpt-6.2-sol', input_tokens: 10, output_tokens: 20, reasoning_tokens: 5 })
    ).toEqual([
      expect.objectContaining({
        model: { provider: 'openai', model: 'gpt-6.2-sol' },
        unit: 'input_token',
        quantity: 10
      }),
      expect.objectContaining({ unit: 'output_token', quantity: 20 })
    ])
  })

  it('the estimate adds the author (unknown with Default); no upper bound', () => {
    const def = estimateImage(
      'gpt-image-2.6-flare',
      opts({ format: 'svg', extras: { svgModel: 'default' } }),
      10,
      0
    )!
    expect(def.some((l) => l.model.model === 'svg-author')).toBe(true)
    const sol = estimateImage(
      'gpt-image-2.6-flare',
      opts({ format: 'svg', extras: { svgModel: 'gpt-6.2-sol' } }),
      10,
      0
    )!
    expect(
      sol.find((l) => l.model.model === 'gpt-6.2-sol' && l.unit === 'output_token')
    ).toBeTruthy()
    // The author's tokens have no documented limit: with the daily cap on, no SVG.
    expect(boundImage('gpt-image-2.6-flare', opts({ format: 'svg' }), 10, [])).toBeNull()
  })
})

describe('making an SVG (fake OpenAI)', () => {
  it('saved cleaned (no script, no handler), with the author’s tokens in its cost', async () => {
    h = await chatHarness('svg-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 1 } }
    })
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a bakery logo', {
        mode: 'direct',
        imageModel: FLARE,
        image: svgImage(h, 'gpt-6.2-sol')
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(imageBodies(h)[0]).toMatchObject({ output_format: 'svg', svg: { model: 'gpt-6.2-sol' } })
    const asset = h.db.assets.get(images(a)[0].assetId!)!
    expect(asset).toMatchObject({ format: 'svg', mime: 'image/svg+xml' })
    const text = await readFile(asset.path, 'utf8')
    expect(text).toContain('<rect width="64" height="64" fill="#3a7"/>')
    expect(text).not.toMatch(/script|onload|alert/i)
    const author = asset.cost!.lines.filter((l) => l.model.model === 'gpt-6.2-sol')
    expect(author.map((l) => [l.unit, l.quantity])).toEqual([
      ['input_token', 2000],
      ['output_token', 5000]
    ])
    expect(author.every((l) => typeof l.usd === 'number' && l.usd > 0)).toBe(true)
  })

  it('Chat mode: the app’s image tool, so the author is sent and its tokens billed', async () => {
    h = await chatHarness('svg-chat', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 1 } }
    })
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('make an image of a bakery logo', {
        imageModel: FLARE,
        image: svgImage(h, 'gpt-6.2-sol')
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const chat = h.fake.responses.bodies.filter((b) => b.path === '/v1/responses')[0].body
    const tools = (chat.tools as { type: string; name?: string }[]).map((t) => t.name ?? t.type)
    // Not the built-in tool (it doesn't take the author, or bill svg_usage here).
    expect(tools).not.toContain('image_generation')
    expect(tools).toContain('create_image')
    expect(imageBodies(h)[0]).toMatchObject({ output_format: 'svg', svg: { model: 'gpt-6.2-sol' } })
    expect(images(a)[0]).toMatchObject({ status: 'done', gifTool: true })
    // The tool's cost is on the reply (the author's tokens with the image's).
    const author = a.cost!.lines.filter(
      // The author's tokens are image costs (the chat's own are 'chat').
      (l) => l.model.model === 'gpt-6.2-sol' && l.category === 'image'
    )
    expect(author.map((l) => [l.unit, l.quantity])).toEqual([
      ['input_token', 2000],
      ['output_token', 5000]
    ])
  })

  it('Default author: its price is unknown, so the gate asks first', async () => {
    h = await chatHarness('svg-default', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 1 } }
    })
    const s = h.chat.createSession()
    const est = await h.chat.estimate(
      s.id,
      h.draft('a bakery logo', { mode: 'direct', imageModel: FLARE, image: svgImage(h) })
    )
    expect(est.cost.unknown).toBe(true)
    expect(est.confirm).toMatchObject({ reason: 'unknown-price' })
  })

  it('with the daily cap on, an SVG isn’t sent (its author has no limit)', async () => {
    h = await chatHarness('svg-cap', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a bakery logo', {
        mode: 'direct',
        imageModel: FLARE,
        image: svgImage(h, 'gpt-6.2-sol')
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a).toMatchObject({ status: 'failed' })
    expect(a.error?.title).toBe('Daily cap reached')
    expect(a.error?.message).toMatch(/isn’t known.*hard stop/)
    expect(imageBodies(h)).toHaveLength(0)
  })

  it('an account without SVG model selection: refused, nothing charged (not remembered since 1.9.2)', async () => {
    h = await chatHarness('svg-refused', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 1 } }
    })
    h.key.value = 'sk-fake-svg_no_selection-svgsvg0001'
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a bakery logo', {
        mode: 'direct',
        imageModel: FLARE,
        image: svgImage(h, 'gpt-6.2-sol')
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a).toMatchObject({ status: 'failed', charged: 'no' })
    expect(a.error?.optionRefused).toMatchObject({ option: 'svgModel', label: 'SVG author' })
  })
})
