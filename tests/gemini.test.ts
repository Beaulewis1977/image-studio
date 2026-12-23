// Google Gemini (Phase 9a): the provider against its fake server, and mixing
// it with OpenAI through the real chat service. Fake servers only: no real
// API is ever called and nothing is charged.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { costOf } from '../src/shared/pricing'
import { ProviderError, type ContextImage, type ContextItem } from '../src/main/providers/types'
import { geminiError, classifyGeminiError } from '../src/main/providers/gemini/errors'
import { boundImage, geminiPrices, chatHint } from '../src/main/providers/gemini/prices'
import {
  imageUsage,
  knownSteps,
  runImages,
  toInput
} from '../src/main/providers/gemini/interactions'
import { fillNulls, plainSchema } from '../src/main/providers/plain-schema'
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
import { photo } from './edit-fixtures'
import { harnessChanged, until } from './until'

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
    // Google's answer for 2.5 Flash-Lite with a new key (real-data check, 2026-11-27): retired.
    const gone =
      'This model models/gemini-2.5-flash-lite is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite for the latest features and improvements.'
    expect(classifyGeminiError(404, { error: { code: 'not_found', message: gone } })).toMatchObject(
      { kind: 'model_retired', title: 'Model retired', retryable: false }
    )
    expect(classifyGeminiError(404, { error: { message: gone } }).kind).toBe('model_retired')
    expect(classifyGeminiError(404, { error: { message: gone } }).message).toContain(
      'gemini-3.5-flash-lite'
    )
    // Any other 404 stays "not found".
    expect(classifyGeminiError(404, { error: { code: 'not_found', message: 'x' } }).kind).toBe(
      'not_found'
    )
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
    expect(plainSchema(schema)).toEqual({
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
    // On Google's list but refused for new keys: not mapped, not offered.
    expect(ids).not.toContain('gemini-2.5-flash-lite')
    expect(ids).toContain('gemini-3.5-flash-lite')
    // 1.9.0: the one new chat model (generateContent, a strict name), offered
    // as New with no guessed options; nothing else the list has.
    const fresh = h.registry
      .get('google')!
      .models()
      .filter((m) => !m.known)
    expect(fresh.map((m) => m.ref.model)).toEqual(['gemini-5-flash'])
    expect(fresh[0].chat).toEqual({
      streaming: true,
      maxOutputTokens: 4096,
      functionTools: false,
      imageInput: false,
      pdfInput: false
    })
    for (const id of [
      'gemini-5-pro', // countTokens only
      'gemini-3.7-flash', // routed: not offered
      'gemini-5-flash-tts',
      'gemini-5-live',
      'gemini-embedding-3',
      'gemini-flash-latest',
      'gemma-5-31b-it',
      'lyria-4'
    ])
      expect(ids, id).not.toContain(id)
    const lite = h.registry
      .get('google')!
      .models()
      .find((m) => m.ref.model === 'gemini-3.1-flash-lite-image')!
    expect(lite.image).toMatchObject({
      mask: false,
      // 3 references: checked in the real-data check (2026-11-27).
      maxInputImages: 3,
      backgrounds: ['auto'],
      maxCount: 1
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

  it('Direct mode with Nano Banana 2.1: one image per send (count 3 asked, 1 made), one request', async () => {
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
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    const sent = h.gemini.bodies.filter((b) => b.response_format)
    expect(sent).toHaveLength(1)
    expect(sent[0].response_format).toEqual({
      type: 'image',
      aspect_ratio: '1:1',
      image_size: '2K'
    })
    // Priced as one image: 1,680 image tokens (2K).
    const imageTokens = (a.cost?.lines ?? [])
      .filter((l) => l.unit === 'image_output_token')
      .reduce((s, l) => s + l.quantity, 0)
    expect(imageTokens).toBe(1680)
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

  it('stopped before it’s sent: nothing goes to Google, nothing is charged', async () => {
    const server = await startFakeGemini()
    try {
      const stop = new AbortController()
      stop.abort()
      await expect(
        runImages(clientOn(server.base), imageReq(1), ctxOf(stop.signal))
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
      (drops) => toInput(items, {}, undefined, drops).then((input) => ({ input })),
      1_400_000
    )
    expect(bodyBytes(body)).toBeLessThanOrEqual(1_400_000)
    const sent = JSON.stringify(body)
    expect(sent).toMatch(/\[Image img_1/) // the older one went as a line
    expect((sent.match(/"type":"image"/g) ?? []).length).toBe(1)
    await expect(
      fitRequest(
        (drops) => toInput(items, {}, undefined, drops).then((input) => ({ input })),
        500_000
      )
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

describe('a chat reply with no usage reported (review 2, 6)', () => {
  it.each([
    'chatnousage',
    'chathalfusage',
    // Review re-check, 1: no output reported beside its thinking, and both 0 though it wrote text.
    'chatnooutput',
    'chatzerousage'
  ])('%s: counts what was held, never less', async (how) => {
    h = await chatHarness(`gemini-${how}`, {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    h.gemini.setScenario(how)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hello', { mode: 'general', chatModel: GEMINI_CHAT }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const hold = h.jobs.forMessage(a.id)[0].hold!
    expect(hold).toBeGreaterThan(0)
    expect(a.cost!.usd).toBeCloseTo(hold, 12)
    expect(a.cost!.unknown).toBe(false)
    const t = h.spend.today()
    expect([t.spent, t.reserved]).toEqual([a.cost!.usd, 0])
    expect(a.notices!.join(' ')).toMatch(/Google didn’t report .* what was held for it is counted/)
  })

  it('a new model with no price: its cost stays unknown', async () => {
    h = await chatHarness('gemini-new-nousage')
    h.gemini.setScenario('chatnousage')
    const model = { provider: 'google', model: 'gemini-5-flash' }
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hello', { mode: 'general', chatModel: model }))
    const waiting = async () => (await h!.messages(s.id)).find((m) => m.confirm?.card)
    await until('its card', async () => !!(await waiting()), harnessChanged(h))
    await h.ok(s.id, (await waiting())!.id)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.cost!.unknown).toBe(true)
    expect(h.spend.unpricedIn({ start: 0, end: Date.now() + 60_000 })).toEqual({ google: 1 })
  })
})

describe('one image per send (Gemini’s count is 1)', () => {
  it('every Gemini image model offers a count of 1', async () => {
    const { mappedIds, modelInfo } = await import('../src/main/providers/gemini/capabilities')
    const caps = mappedIds()
      .map((id) => modelInfo(id, () => undefined)?.image)
      .filter((c) => !!c)
    expect(caps.length).toBeGreaterThan(0)
    for (const c of caps) expect(c.maxCount).toBe(1)
  })

  it('Direct mode through the gate: one confirmation, then one request and one image', async () => {
    h = await chatHarness('gemini-gate', {
      spending: { askAboveUsd: 0, dailyCap: { enabled: false, usd: 5 } }
    })
    const s = h.chat.createSession()
    const m = await h.chat.send(
      s.id,
      h.draft('a red kite', {
        mode: 'direct',
        imageModel: GEMINI_IMAGE,
        image: { ...h.draft('').image, size: '1:1', quality: '', format: 'png', count: 2 }
      })
    )
    await until(
      "const v = await h!.chat.view(s.id) v.messages.find((x) => x.id === m.id)?.status !== 'waiting' → false",
      async () => {
        const v = await h!.chat.view(s.id)
        if (v.messages.find((x) => x.id === m.id)?.status !== 'waiting') throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    const v = await h.chat.view(s.id)
    expect(v.messages.find((x) => x.id === m.id)?.confirm).toMatchObject({ reason: 'over-limit' })
    expect(h.gemini.bodies.filter((b) => b.response_format)).toHaveLength(0)
    await h.ok(s.id, m.id)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(h.gemini.bodies.filter((b) => b.response_format)).toHaveLength(1)
    // Only what ran is charged; nothing is left held.
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('Variations with a Gemini model make 1 image, whatever count is asked', async () => {
    h = await chatHarness('gemini-variation')
    const s = h.chat.createSession()
    const direct = { mode: 'direct' as const, imageModel: GEMINI_IMAGE }
    await h.chat.send(s.id, h.draft('a red fox', direct))
    const id = images(reply(await h.idle(s.id)))[0].assetId!
    const base = { ...(await h.chat.defaults(s.id)), imageModel: GEMINI_IMAGE }
    await h.chat.runAction(s.id, base, { kind: 'variation', sourceId: id }, { count: 3 })
    const a = reply(await h.idle(s.id))
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(h.gemini.bodies.filter((b) => b.response_format)).toHaveLength(2)
  })
})

describe('input images are counted as Google bills them (1,120 tokens each)', () => {
  it('the estimate never scales them down by pixels, and the bound stays above it', async () => {
    h = await chatHarness('gemini-input-tokens')
    // Small references count 1,120 each (Google billed 3,360 for three 512×512 ones).
    const s = h.chat.createSession()
    const refs = []
    for (const seed of [1, 2, 3])
      refs.push((await h.uploads.add(photo(512, 512, { seed }), `ref${seed}.png`)).asset)
    const est = await h.chat.estimate(
      s.id,
      h.draft('the three shapes in a row', {
        mode: 'direct',
        imageModel: GEMINI_IMAGE,
        attachments: refs.map((r) => ({ assetId: r.id, role: 'reference' as const }))
      })
    )
    expect(est.inputProblem).toBeUndefined()
    const line = est.cost.lines.find((l) => l.unit === 'image_input_token')
    expect(line?.quantity).toBe(3 * 1120)
    // The daily cap's bound counts each at its most (2,240): never below the estimate.
    const bound = boundImage(
      GEMINI_IMAGE.model,
      { count: 1, partialImages: 0, extras: {} },
      30,
      refs.map(() => ({ width: 512, height: 512 }))
    )
    const boundIn = bound?.find((l) => l.unit === 'image_input_token')?.quantity ?? 0
    expect(boundIn).toBeGreaterThanOrEqual(3 * 1120)
  })
})
