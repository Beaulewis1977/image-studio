// Options are sent to a model only when the capability map confirms them for
// it. Unconfirmed ones are shown as unavailable ("not confirmed in the docs"),
// and a new image model drops the extras it doesn't take (and says which).
// An option the provider refuses (HTTP 400, nothing charged) is remembered for
// the model for a week, the reply says so with Retry (which sends it without
// that option), and the chat model isn't asked to try again. From the real-data
// check: GPT-Image 2.5 Sunburst with complexity "high" was refused twice.
// Fake servers only (never a real API); the fake refuses complexity on 2.5 as
// OpenAI did.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { appliedExtras, coerceImageOptions } from '../src/shared/options'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { buildCatalog } from '../src/main/providers/openai/catalog'
import { catalogInfo } from '../src/main/providers/openai/model-info'
import { chatHarness, OPENAI_IMAGE, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const SUNBURST_25 = { provider: 'openai', model: 'gpt-image-2.5-sunburst' }
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const imageBodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path.startsWith('/v1/images/')).map((b) => b.body)
const responseBodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const capsOf = (id: string) => {
  const m = (n: string) => ({ id: n, created: 0, owned_by: 'system' })
  return catalogInfo(
    buildCatalog([m(id)] as never, new Date(Date.UTC(2026, 10, 18))),
    () => undefined
  )[0].image!
}
const withComplexity = (x: ChatHarness, level = 'high') => ({
  ...x.draft('').image,
  extras: { moderation: 'auto', compression: 100, complexity: level }
})

describe('only what the capability map confirms is sent', () => {
  it('GPT-Image 2.5: complexity, GIF and SVG are shown as not confirmed, and never sent', () => {
    const caps = capsOf('gpt-image-2.5-sunburst')
    expect(caps.extras.find((x) => x.id === 'complexity')?.unavailable).toMatch(
      /Not confirmed in the docs/
    )
    expect(caps.formats).not.toContain('gif')
    expect(caps.formats).not.toContain('svg')
    expect(caps.unconfirmedFormats).toEqual(['gif', 'svg'])
    const values = { ...DEFAULT_SETTINGS.generation, extras: { complexity: 'high' } }
    expect(appliedExtras(values, caps).complexity).toBeUndefined()
    // 2.6 has it, confirmed.
    expect(appliedExtras(values, capsOf('gpt-image-2.6-sunburst')).complexity).toBe('high')
  })

  it('switching to a model that can’t use an extra drops it, and says what changed', () => {
    const values = { ...DEFAULT_SETTINGS.generation, extras: { complexity: 'high' } }
    const r = coerceImageOptions(values, capsOf('gpt-image-2.5-sunburst'), 'GPT-Image 2.5 Sunburst')
    expect(r.value.extras.complexity).toBeUndefined()
    expect(r.changes).toContain(
      'Complexity: not used with GPT-Image 2.5 Sunburst (not confirmed in the docs for this model) (was High)'
    )
  })

  it('the real-data case: chat with GPT-Image 2.5 Sunburst and complexity “high” makes the image', async () => {
    h = await chatHarness('opt-25-chat', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('make an image of a red bicycle', {
        imageModel: SUNBURST_25,
        image: withComplexity(h)
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(tools(a)).toHaveLength(1)
    expect(tools(a)[0]).toMatchObject({ name: 'create_image', status: 'done' })
    expect(images(a)[0]).toMatchObject({ status: 'done' })
    expect(imageBodies(h)).toHaveLength(1)
    expect(imageBodies(h)[0].complexity).toBeUndefined()
  })

  it('Direct and the built-in tool don’t send it to 2.5 either', async () => {
    h = await chatHarness('opt-25-direct')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a red bicycle', {
        mode: 'direct',
        imageModel: SUNBURST_25,
        image: withComplexity(h)
      })
    )
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(imageBodies(h)[0].complexity).toBeUndefined()
    await h.chat.send(
      s.id,
      h.draft('Draw a red bicycle', { imageModel: SUNBURST_25, image: withComplexity(h) })
    )
    expect(reply(await h.idle(s.id)).status).toBe('done')
    const tool = (responseBodies(h)[0].tools as { type: string; complexity?: unknown }[]).find(
      (t) => t.type === 'image_generation'
    )
    expect(tool?.complexity).toBeUndefined()
  })
})

describe('an option the provider refuses', () => {
  it('Direct: not charged, remembered for the model, said clearly; Retry sends it without', async () => {
    h = await chatHarness('opt-refused-direct')
    h.key.value = 'sk-fake-option_refuse-optionoption01'
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a red bicycle', {
        mode: 'direct',
        imageModel: OPENAI_IMAGE,
        image: withComplexity(h, 'low')
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a).toMatchObject({ status: 'failed', charged: 'no' })
    expect(a.error).toMatchObject({
      title: 'Option not accepted',
      optionRefused: { model: 'gpt-image-2.6-sunburst', option: 'complexity', label: 'Complexity' }
    })
    expect(a.error?.message).toMatch(/nothing was charged.*Retry to make it without it/)
    expect(a.cost).toBeUndefined()
    expect(h.spend.today()).toEqual({ spent: 0, reserved: 0 })
    // Shown as unavailable for that model (with when it's tried again), and in Settings.
    const caps = h.openai.models().find((m) => m.ref.model === 'gpt-image-2.6-sunburst')!.image!
    expect(caps.extras.find((x) => x.id === 'complexity')?.unavailable).toMatch(/OpenAI refused it/)
    expect(h.openai.optionStatus()).toMatchObject([
      { model: 'gpt-image-2.6-sunburst', effort: 'complexity' }
    ])
    // Retry: sent without it, and it works.
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(imageBodies(h)).toHaveLength(2)
    expect(imageBodies(h)[1].complexity).toBeUndefined()
  })

  it('the app’s tool: one attempt, not charged, nothing held, the chat model isn’t asked again', async () => {
    h = await chatHarness('opt-refused-tool', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    h.key.value = 'sk-fake-option_refuse-optionoption02'
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('make an image of a red bicycle', { image: withComplexity(h, 'low') })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error?.title).toBe('Option not accepted')
    expect(tools(a)).toHaveLength(1)
    expect(tools(a)[0]).toMatchObject({ status: 'failed', charged: 'no' })
    // One image request, and no second chat request telling the model it failed.
    expect(imageBodies(h)).toHaveLength(1)
    expect(responseBodies(h)).toHaveLength(1)
    expect(h.spend.today().reserved).toBe(0)
  })

  it('the built-in tool: said as an option refusal (2.6 isn’t marked as refused in the tool)', async () => {
    h = await chatHarness('opt-refused-native')
    h.key.value = 'sk-fake-option_refuse-optionoption03'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red bicycle', { image: withComplexity(h, 'low') }))
    const a = reply(await h.idle(s.id))
    expect(a).toMatchObject({ status: 'failed', charged: 'no' })
    expect(a.error?.title).toBe('Option not accepted')
    expect(responseBodies(h)).toHaveLength(1)
    expect(h.fallback.status().some((t) => t.status === 'rejected')).toBe(false)
  })
})
