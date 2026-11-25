// Google Gemini (Phase 9a): the provider against its fake server, and mixing
// it with OpenAI through the real chat service. Fake servers only: no real
// API is ever called and nothing is charged.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { costOf } from '../src/shared/pricing'
import { ProviderError, type ContextImage, type ContextItem } from '../src/main/providers/types'
import { geminiError, classifyGeminiError } from '../src/main/providers/gemini/errors'
import { geminiPrices, chatHint } from '../src/main/providers/gemini/prices'
import {
  fillNulls,
  geminiSchema,
  imageUsage,
  knownSteps,
  runImages,
  toInput
} from '../src/main/providers/gemini/interactions'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { startFakeGemini, FAKE_GEMINI_KEY } from '../tools/fake-gemini/server'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  OPENAI_CHAT,
  OPENAI_IMAGE,
  type ChatHarness
} from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')

const img = (handle: string, o: Partial<ContextImage> = {}): ContextImage => ({
  assetId: handle,
  handle,
  mime: 'image/png',
  load: async () => new Uint8Array([1, 2, 3]),
  ...o
})

describe('prices', () => {
  it('a price that changes on a date is used from the day before (never counts low)', () => {
    const carbon = (d: string) =>
      geminiPrices(new Date(`${d}T12:00:00`)).entries.find(
        (e) => e.model === 'gemini-4-carbon' && e.unit === 'input_token'
      )!.usd
    expect(carbon('2026-11-29')).toBe(2)
    expect(carbon('2026-11-30')).toBe(4)
    expect(carbon('2026-12-05')).toBe(4)
    const flash = (d: string) =>
      geminiPrices(new Date(`${d}T12:00:00`)).entries.find(
        (e) => e.model === 'gemini-3.8-flash' && e.unit === 'output_token'
      )!.usd
    expect(flash('2026-12-30')).toBe(3.75)
    expect(flash('2026-12-31')).toBe(7.5)
    expect(chatHint('gemini-3.8-flash', new Date('2026-12-01T12:00:00'))).toMatch(/from 2027-01-01/)
  })

  it('an image’s usage is priced per kind: image tokens, text and thinking, input', () => {
    const lines = imageUsage(
      'gemini-nano-banana-2.1',
      {
        total_input_tokens: 1140,
        input_tokens_by_modality: [
          { modality: 'text', tokens: 20 },
          { modality: 'image', tokens: 1120 }
        ],
        total_output_tokens: 1120,
        output_tokens_by_modality: [{ modality: 'image', tokens: 1120 }],
        total_thought_tokens: 200
      },
      true
    )
    const cost = costOf(lines, { google: geminiPrices(new Date('2026-11-24T12:00:00')) })
    expect(cost.unknown).toBe(false)
    // 1120 image tokens at $30/M = $0.0336; 200 thinking at $7.50/M; 1140 input at $1.50/M.
    expect(cost.usd).toBeCloseTo(0.0336 + 0.0015 + 0.00171, 6)
  })

  it('without a breakdown, output counts at the image price (never low)', () => {
    const lines = imageUsage('gemini-nano-banana-2.1', { total_output_tokens: 1000 }, true)
    expect(lines.find((l) => l.unit === 'image_output_token')?.quantity).toBe(1000)
  })
})

describe('errors', () => {
  it('maps Google’s codes to the app’s kinds', () => {
    expect(
      classifyGeminiError(402, { error: { code: 'payment_required', message: 'x' } })
    ).toMatchObject({
      kind: 'credit_exhausted',
      retryable: false
    })
    expect(classifyGeminiError(401, { error: { code: 'authentication' } }).kind).toBe('invalid_key')
    expect(classifyGeminiError(429, { error: { code: 'quota_exceeded' } }).kind).toBe('quota')
    expect(classifyGeminiError(429, {}).kind).toBe('rate_limit')
    expect(geminiError('image_safety', 'x')).toMatchObject({ kind: 'moderation', retryable: false })
    expect(classifyGeminiError(503, null).kind).toBe('overloaded')
    // Never a key in a message.
    expect(
      JSON.stringify(classifyGeminiError(401, { error: { code: 'authentication' } }))
    ).not.toMatch(/sk-|AIza/)
  })
})

describe('tool schemas', () => {
  const schema = {
    type: 'object',
    additionalProperties: false,
    properties: {
      prompt: { type: 'string' },
      count: { type: ['integer', 'null'] },
      mode: { type: ['string', 'null'], enum: ['a', 'b', null] }
    },
    required: ['prompt', 'count', 'mode']
  }
  it('strict-mode nullables become optional fields Gemini takes', () => {
    expect(geminiSchema(schema)).toEqual({
      type: 'object',
      properties: {
        prompt: { type: 'string' },
        count: { type: 'integer' },
        mode: { type: 'string', enum: ['a', 'b'] }
      },
      required: ['prompt']
    })
  })
  it('what the model leaves out comes back as null, as strict mode sends it', () => {
    expect(fillNulls({ prompt: 'x' }, schema)).toEqual({ prompt: 'x', count: null, mode: null })
    expect(fillNulls({ prompt: 'x', count: 2 }, schema)).toEqual({
      prompt: 'x',
      count: 2,
      mode: null
    })
  })
})

describe('the conversation, rebuilt from the app’s own copy (stateless)', () => {
  it('another provider’s turns go as text, their tool calls and results too', async () => {
    const items: ContextItem[] = [
      { key: 'u1', role: 'user', text: 'Draw a fox', images: [] },
      {
        key: 'a1',
        role: 'assistant',
        text: 'On it.',
        images: [],
        toolCalls: [{ id: 'call_1', name: 'create_image', args: { prompt: 'fox' } }]
      },
      {
        key: 't1',
        role: 'tool',
        callId: 'call_1',
        name: 'create_image',
        output: 'Made img_1',
        images: []
      },
      { key: 'u2', role: 'user', text: 'Now darker', images: [] }
    ]
    const input = await toInput(items, {})
    expect(input.map((s) => s.type)).toEqual([
      'user_input',
      'model_output',
      'user_input',
      'user_input'
    ])
    expect(JSON.stringify(input[1])).toMatch(/You called create_image/)
    // Nothing that would need a signature Google never gave.
    expect(input.some((s) => s.type === 'function_call' || s.type === 'function_result')).toBe(
      false
    )
  })

  it('its own turns go back exactly as received, and their results as function_result', async () => {
    const steps = [
      { type: 'thought', signature: 'SIG' },
      { type: 'function_call', id: 'fc1', name: 'create_image', arguments: { prompt: 'fox' } }
    ]
    const items: ContextItem[] = [
      { key: 'u1', role: 'user', text: 'Draw a fox', images: [] },
      {
        key: 'a1',
        role: 'assistant',
        text: '',
        images: [],
        toolCalls: [{ id: 'fc1', name: 'create_image', args: { prompt: 'fox' } }]
      },
      {
        key: 't1',
        role: 'tool',
        callId: 'fc1',
        name: 'create_image',
        output: 'Made img_1',
        images: [img('img_1')]
      }
    ]
    const input = await toInput(items, { a1: steps })
    expect(input.slice(1, 3)).toEqual(steps)
    expect(input[3]).toMatchObject({
      type: 'function_result',
      call_id: 'fc1',
      name: 'create_image'
    })
    expect(JSON.stringify(input[3])).toMatch(/"type":"image"/)
  })

  it('the last turn’s steps are matched to the reply that followed it', () => {
    const items: ContextItem[] = [
      { key: 'u1', role: 'user', text: 'hi', images: [] },
      { key: 'a1#0', role: 'assistant', text: 'hello', images: [], toolCalls: [] },
      { key: 'u2', role: 'user', text: 'again', images: [] }
    ]
    const known = knownSteps(
      {
        provider: 'google',
        model: 'm',
        lastKey: 'u1',
        count: 1,
        at: 0,
        data: { steps: {}, pending: { after: 'u1', steps: [{ type: 'thought', signature: 'S' }] } }
      },
      items
    )
    expect(known['a1#0']).toEqual([{ type: 'thought', signature: 'S' }])
    // Another provider's note is ignored.
    expect(
      knownSteps(
        { provider: 'openai', model: 'm', lastKey: 'u1', count: 1, at: 0, data: {} },
        items
      )
    ).toEqual({})
  })

  it('a withheld image never goes as pixels; one over the 20 MB limit is refused', async () => {
    const withheld = img('img_1', { withheld: true })
    const input = await toInput([{ key: 'u1', role: 'user', text: 'look', images: [withheld] }], {})
    expect(JSON.stringify(input)).not.toMatch(/"type":"image"/)
    await expect(
      toInput([{ key: 'u1', role: 'user', text: 'look', images: [img('img_2')] }], {}, 2)
    ).rejects.toThrow(/20 MB/)
  })
})

describe('against the fake server', () => {
  it('the key only in its header, the revision pinned, nothing stored at Google', async () => {
    h = await chatHarness('gemini-wire')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('hello there', { chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.text).toMatch(/Gemini heard: hello there/)
    const calls = h.gemini.calls.filter((c) => c.path === '/v1beta/interactions')
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((c) => c.keyed && !c.keyInUrl && c.revision === '2026-05-20')).toBe(true)
    expect(h.gemini.bodies.every((b) => b.store === false)).toBe(true)
    expect(a.cost?.lines.every((l) => l.model.provider === 'google')).toBe(true)
    expect(a.cost?.usd).toBeGreaterThan(0)
  })

  it('reads the models list (every page); only the mapped stable models are offered', async () => {
    h = await chatHarness('gemini-models')
    const ids = h.registry
      .get('google')!
      .models()
      .map((m) => m.ref.model)
    expect(ids).toContain('gemini-4-hydrogen')
    expect(ids).toContain('gemini-nano-banana-2.1')
    // Listed by the fake but not mapped: a preview and a TTS model.
    expect(ids).not.toContain('gemini-3.1-pro-preview')
    expect(ids).not.toContain('gemini-3.8-flash-tts')
    // Mapped but not on this key's list: not offered.
    expect(ids).not.toContain('gemini-4-carbon')
    const lite = h.registry
      .get('google')!
      .models()
      .find((m) => m.ref.model === 'gemini-3.1-flash-lite-image')!
    expect(lite.image).toMatchObject({
      mask: false,
      maxInputImages: 1,
      backgrounds: ['auto'],
      maxCount: 4
    })
  })

  it('Gemini chat with an OpenAI image model: the call runs on OpenAI, the thought comes back signed', async () => {
    h = await chatHarness('gemini-mix-a')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a lighthouse', {
        chatModel: GEMINI_CHAT,
        imageModel: OPENAI_IMAGE
      })
    )
    const a = reply(await h.idle(s.id))
    expect(tools(a)[0]).toMatchObject({ name: 'create_image', status: 'done', model: OPENAI_IMAGE })
    expect(h.fake.responses.bodies.some((b) => b.path === '/v1/images/generations')).toBe(true)
    // The call, then the answer with the tool's result (the fake refuses it unsigned).
    const chats = h.gemini.bodies.filter((b) => !b.response_format)
    expect(chats).toHaveLength(2)
    const second = JSON.stringify(chats[1].input)
    expect(second).toMatch(/"type":"function_result"/)
    expect(second).toMatch(/"signature":"c2lnbmF0dXJlLWZha2UtZ2VtaW5p"/)
    expect(images(a)[0].status).toBe('done')
    const by = h.db.sessions.get(s.id)?.costByProvider ?? {}
    expect(by.google).toBeGreaterThan(0)
    expect(by.openai).toBeGreaterThan(0)
  })

  it('OpenAI chat with a Gemini image model: the image comes from Google, saved like any other', async () => {
    h = await chatHarness('gemini-mix-b')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a sailboat', {
        chatModel: OPENAI_CHAT,
        imageModel: GEMINI_IMAGE,
        image: {
          size: '16:9',
          quality: '',
          background: 'auto',
          count: 1,
          format: 'jpeg',
          partialImages: 0,
          extras: { thinking_level: 'minimal' }
        }
      })
    )
    const a = reply(await h.idle(s.id))
    const [t] = tools(a)
    expect(t).toMatchObject({ name: 'create_image', status: 'done', model: GEMINI_IMAGE })
    const body = h.gemini.bodies.find((b) => b.response_format)!
    expect(body.response_format).toEqual({
      type: 'image',
      aspect_ratio: '16:9',
      mime_type: 'image/jpeg'
    })
    // The lite model has only 1K: no image_size is sent.
    expect(body.generation_config).toEqual({ thinking_level: 'minimal' })
    const im = images(a)[0]
    expect(im.status).toBe('done')
    expect(h.db.assets.get(im.assetId!)?.imageRef).toEqual(GEMINI_IMAGE)
  })

  it('Direct mode with Nano Banana 2.1: one request per image (count 3), each priced', async () => {
    h = await chatHarness('gemini-direct')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a red kite', {
        mode: 'direct',
        imageModel: { provider: 'google', model: 'gemini-nano-banana-2.1' },
        image: {
          size: '1:1',
          quality: '',
          background: 'auto',
          count: 3,
          format: 'png',
          partialImages: 0,
          extras: { image_size: '2K' }
        }
      })
    )
    const a = reply(await h.idle(s.id))
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(3)
    const sent = h.gemini.bodies.filter((b) => b.response_format)
    expect(sent).toHaveLength(3)
    expect(sent[0].response_format).toEqual({
      type: 'image',
      aspect_ratio: '1:1',
      image_size: '2K'
    })
    // One cost line per request: 3 × 1,680 image tokens (2K) in all.
    const imageTokens = (a.cost?.lines ?? [])
      .filter((l) => l.unit === 'image_output_token')
      .reduce((s, l) => s + l.quantity, 0)
    expect(imageTokens).toBe(3 * 1680)
  })

  it('switching from OpenAI to Gemini mid-chat works from the app’s copy alone', async () => {
    h = await chatHarness('gemini-switch')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Tell me about foxes', { chatModel: OPENAI_CHAT }))
    await h.idle(s.id)
    await h.chat.send(
      s.id,
      h.draft('And wolves?', { chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const input = h.gemini.bodies.at(-1)!.input as { type: string }[]
    expect(input.map((x) => x.type)).toEqual(['user_input', 'model_output', 'user_input'])
  })
})

describe('images, straight from the provider', () => {
  const client = async (scenario = 'ok') => {
    const server = await startFakeGemini({ scenario })
    const c = new GeminiClient({
      base: server.base,
      fetcher: createFetcher(),
      streamFetcher: createStreamFetcher(),
      getKey: async () => FAKE_GEMINI_KEY
    })
    return { server, c }
  }
  const req = {
    model: 'gemini-3.1-flash-lite-image',
    prompt: 'a fox',
    options: { count: 1, partialImages: 0, extras: {} },
    inputs: []
  }
  const ctx = { signal: new AbortController().signal, onJob: async () => undefined }

  it('a blocked image is a safety error, never retried', async () => {
    const { server, c } = await client('blocked')
    try {
      await expect(runImages(c, req, ctx)).rejects.toMatchObject({
        info: { kind: 'moderation', retryable: false }
      })
    } finally {
      await server.close()
    }
  })

  it('no picture back: “no image”, maybe charged (its hold stays)', async () => {
    const { server, c } = await client('noimage')
    try {
      const e = await runImages(c, req, ctx).catch((x: unknown) => x)
      expect(e).toBeInstanceOf(ProviderError)
      expect((e as ProviderError).charged).toBe('maybe')
      expect((e as ProviderError).info.message).toMatch(/No image came back/)
    } finally {
      await server.close()
    }
  })

  it('a used-up Prepay balance (402) says so, with the billing page', async () => {
    const { server, c } = await client('payment')
    try {
      await expect(runImages(c, req, ctx)).rejects.toMatchObject({
        info: { kind: 'credit_exhausted', link: { url: 'https://aistudio.google.com/billing' } },
        charged: 'no'
      })
    } finally {
      await server.close()
    }
  })
})

describe('review fixes (PR #27)', () => {
  const ctxOf = (signal = new AbortController().signal) => ({
    signal,
    onJob: async () => undefined
  })
  const clientOn = (base: string) =>
    new GeminiClient({
      base,
      fetcher: createFetcher(),
      streamFetcher: createStreamFetcher(),
      getKey: async () => FAKE_GEMINI_KEY
    })
  const imageReq = (count: number) => ({
    model: 'gemini-nano-banana-2.1',
    prompt: 'a fox',
    options: { count, partialImages: 0, extras: {} },
    inputs: []
  })

  it('a batch whose second request may have been charged counts it at its bound (as an estimate)', async () => {
    const server = await startFakeGemini({ scenario: 'dropsecond' })
    try {
      const out = await runImages(clientOn(server.base), imageReq(3), ctxOf())
      expect(out.results).toHaveLength(1)
      const estimated = out.usage.filter((l) => l.estimated)
      // Image tokens and the whole output limit as thinking, for the one that dropped.
      expect(estimated.find((l) => l.unit === 'image_output_token')?.quantity).toBe(1120)
      expect(estimated.find((l) => l.unit === 'output_token')?.quantity).toBe(32_768)
      expect(out.notices?.join(' ')).toMatch(/Made 1 of 3 images/)
      // The third was never sent.
      expect(server.bodies.filter((b) => b.response_format)).toHaveLength(2)
    } finally {
      await server.close()
    }
  })

  it('a stopped batch sends nothing more', async () => {
    const server = await startFakeGemini()
    try {
      const stop = new AbortController()
      stop.abort()
      await expect(
        runImages(clientOn(server.base), imageReq(2), ctxOf(stop.signal))
      ).rejects.toMatchObject({
        info: { kind: 'cancelled' },
        charged: 'no'
      })
      expect(server.bodies).toHaveLength(0)
    } finally {
      await server.close()
    }
  })

  it('Nano Banana 2.1 at 4K is priced as 3,780 image tokens (the pricing page)', async () => {
    const { estimateImage } = await import('../src/main/providers/gemini/prices')
    const lines = estimateImage(
      'gemini-nano-banana-2.1',
      { count: 1, partialImages: 0, extras: { image_size: '4K' } },
      10,
      0
    )!
    expect(lines.find((l) => l.unit === 'image_output_token')?.quantity).toBe(3780)
  })

  it('a tool result’s image follows the privacy rules (a later location-free copy wins)', async () => {
    const original = img('img_1', { assetId: 'photo' })
    const clean = img('img_2', { assetId: 'photo', locationFree: true })
    const input = await toInput(
      [
        { key: 'u1', role: 'user', text: 'convert it', images: [] },
        {
          key: 'a1',
          role: 'assistant',
          text: '',
          images: [],
          toolCalls: [{ id: 'c1', name: 'convert_media', args: {} }]
        },
        {
          key: 't1',
          role: 'tool',
          callId: 'c1',
          name: 'convert_media',
          output: 'Done',
          images: [original]
        },
        { key: 'u2', role: 'user', text: 'and this one', images: [clean] }
      ],
      {}
    )
    const toolPart = JSON.stringify(input[2])
    expect(toolPart).not.toMatch(/"type":"image"/)
    expect(toolPart).toMatch(/\[Image img_1/)
    // The location-free copy (the message being answered) still goes.
    expect(JSON.stringify(input[3])).toMatch(/"type":"image"/)
  })

  it('the whole request is measured: older images make room, and one that can’t fit is refused', async () => {
    const big = (h: string, n: number) => img(h, { load: async () => new Uint8Array(n).fill(7) })
    const items: ContextItem[] = [
      { key: 'u1', role: 'user', text: 'old', images: [big('img_1', 600_000)] },
      { key: 'a1', role: 'assistant', text: 'ok', images: [], toolCalls: [] },
      { key: 'u2', role: 'user', text: 'x'.repeat(300_000), images: [big('img_2', 300_000)] }
    ]
    const { fitRequest, bodyBytes } = await import('../src/main/providers/gemini/interactions')
    const body = await fitRequest(
      (budget) => toInput(items, {}, budget).then((input) => ({ input })),
      1_400_000
    )
    expect(bodyBytes(body)).toBeLessThanOrEqual(1_400_000)
    const sent = JSON.stringify(body)
    expect(sent).toMatch(/\[Image img_1/) // the older one went as a line
    expect((sent.match(/"type":"image"/g) ?? []).length).toBe(1)
    await expect(
      fitRequest((budget) => toInput(items, {}, budget).then((input) => ({ input })), 500_000)
    ).rejects.toThrow(/20 MB/)
  })

  it('the thought blocks of a reply that used the app’s tools still go back next turn', async () => {
    h = await chatHarness('gemini-keep-steps')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a lighthouse', {
        chatModel: GEMINI_CHAT,
        imageModel: OPENAI_IMAGE
      })
    )
    await h.idle(s.id)
    await h.chat.send(
      s.id,
      h.draft('Thanks, and hello', { chatModel: GEMINI_CHAT, imageModel: OPENAI_IMAGE })
    )
    await h.idle(s.id)
    const input = h.gemini.bodies.at(-1)!.input as { type: string; signature?: string }[]
    // Both of the first reply's rounds keep their signed thought, and its call goes as Google's own.
    expect(input.filter((x) => x.type === 'thought' && x.signature).length).toBe(2)
    expect(input.some((x) => x.type === 'function_call')).toBe(true)
    expect(input.some((x) => x.type === 'function_result')).toBe(true)
  })
})

describe('review round 3: a batch stops when what its one confirmation covered changes', () => {
  const firstImageSent = (x: ChatHarness) =>
    x.gemini.calls.filter((c) => c.path === '/v1beta/interactions').length >= 1

  it('Direct mode: the daily cap turned on while image 1 runs stops image 2 (and says so)', async () => {
    h = await chatHarness('gemini-batch-cap')
    h.gemini.hold()
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a red kite', {
        mode: 'direct',
        imageModel: GEMINI_IMAGE,
        image: {
          size: '1:1',
          quality: '',
          background: 'auto',
          count: 3,
          format: 'png',
          partialImages: 0,
          extras: {}
        }
      })
    )
    await vi.waitFor(() => expect(firstImageSent(h!)).toBe(true), { timeout: 10_000 })
    h.settings.spending = { ...h.settings.spending, dailyCap: { enabled: true, usd: 100 } }
    h.gemini.release()
    const a = reply(await h.idle(s.id))
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(h.gemini.bodies.filter((b) => b.response_format)).toHaveLength(1)
    expect(JSON.stringify(a)).toMatch(
      /Made 1 of 3 images: stopped because your daily cap was changed/
    )
    // Only what ran is charged; nothing is left held.
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('Chat mode: the Google credit turned off mid-batch stops it; the card and the model are told why', async () => {
    h = await chatHarness('gemini-batch-card')
    h.gemini.hold()
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a sailboat', {
        chatModel: OPENAI_CHAT,
        imageModel: GEMINI_IMAGE,
        image: {
          size: '1:1',
          quality: '',
          background: 'auto',
          count: 2,
          format: 'png',
          partialImages: 0,
          extras: {}
        }
      })
    )
    await vi.waitFor(() => expect(firstImageSent(h!)).toBe(true), { timeout: 10_000 })
    const google = h.settings.spending.providers.google!
    h.settings.spending = {
      ...h.settings.spending,
      providers: {
        ...h.settings.spending.providers,
        google: { ...google, credit: { ...google.credit, enabled: false } }
      }
    }
    h.gemini.release()
    const a = reply(await h.idle(s.id))
    const [t] = tools(a)
    expect(t.status).toBe('done')
    expect(t.note).toMatch(
      /Made 1 of 2 images: stopped because your billing settings \(credit or budgets\) were changed/
    )
    expect(h.gemini.bodies.filter((b) => b.response_format)).toHaveLength(1)
    // The chat model hears it too (in the tool result it got back).
    expect(JSON.stringify(h.fake.responses.bodies.at(-1)?.body)).toMatch(/Made 1 of 2 images/)
  })
})
