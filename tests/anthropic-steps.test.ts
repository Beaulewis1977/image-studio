// A Claude reply's own tool steps (1.13.0): its hidden thinking goes back
// only while nothing before it changed, and the next step's bound counts
// everything that's billed. Straight against the fake Claude API, which
// refuses thinking whose conversation changed (on every model).

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkApiBase, guardFetch } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { AnthropicClient } from '../src/main/providers/anthropic/client'
import { inputTotal } from '../src/main/providers/anthropic/prices'
import { AnthropicModels } from '../src/main/providers/anthropic/models'
import { AnthropicProvider } from '../src/main/providers/anthropic/provider'
import type {
  ChatContext,
  ChatOutcome,
  ChatRequest,
  ContextImage,
  ContextItem
} from '../src/main/providers/types'
import {
  FAKE_ANTHROPIC_KEY,
  startFakeAnthropic,
  type FakeAnthropic
} from '../tools/fake-anthropic/server'

type Json = Record<string, unknown>

let fake: FakeAnthropic
let provider: AnthropicProvider
beforeEach(async () => {
  fake = await startFakeAnthropic()
  const base = checkApiBase(fake.base, true)
  const guarded = guardFetch(fetch, () => ({ bases: [], anthropic: base }))
  const client = new AnthropicClient({
    base,
    fetcher: createFetcher(guarded),
    streamFetcher: createStreamFetcher(guarded),
    getKey: async () => FAKE_ANTHROPIC_KEY
  })
  // Never loaded or read here: every mapped model is offered.
  const models = new AnthropicModels('unused.json', [], () => client)
  provider = new AnthropicProvider({ client: () => client, models, hasKey: () => true })
})
afterEach(() => fake.close())

const ctx = (): ChatContext => ({
  signal: new AbortController().signal,
  onJob: async () => undefined,
  emit: () => undefined
})
const tool = (name: string) => ({
  name,
  description: `The ${name} tool`,
  parameters: {
    type: 'object',
    properties: { prompt: { type: ['string', 'null'] } },
    required: ['prompt'],
    additionalProperties: false
  }
})
const image = (n: number, more: Partial<ContextImage> = {}): ContextImage => ({
  assetId: `a${n}`,
  handle: `img_${n}`,
  mime: 'image/png',
  load: async () => new Uint8Array([n, 2, 3]),
  ...more
})
const SCRIPT = [0, 1, 2].map((n) => `fcall@${n} one {"prompt":"p${n}"}`).join('\n')
const first = (context: ContextItem[], p: Partial<ChatRequest> = {}): ChatRequest => ({
  model: 'claude-sonnet-5-6',
  instructions: 'Be kind.',
  context,
  tools: [tool('one'), tool('two')],
  resumable: false,
  ...p
})
const asked = (images: ContextImage[] = []): ContextItem => ({
  key: 'u',
  role: 'user',
  text: `Go\n${SCRIPT}`,
  images
})
/** The next step's request, as the chat service makes it. */
const after = (
  req: ChatRequest,
  out: ChatOutcome,
  round: number,
  images: ContextImage[] = [],
  p: Partial<ChatRequest> = {}
): ChatRequest => ({
  ...req,
  context: [
    ...req.context,
    { key: `r#${round}`, role: 'assistant', text: 'On it.', images: [], toolCalls: out.toolCalls },
    ...out.toolCalls.map((c): ContextItem => ({
      key: c.id,
      role: 'tool',
      callId: c.id,
      name: c.name,
      output: 'Made.',
      images
    }))
  ],
  ...(out.state ? { state: out.state } : {}),
  ...p
})
const run = (req: ChatRequest): Promise<ChatOutcome> => provider.chat.run(req, ctx())
const sent = (n: number): Json => fake.calls[n].body!
const thinkingIn = (body: Json): number =>
  (body.messages as { content: Json[] }[])
    .flatMap((m) => m.content)
    .filter((b) => b.type === 'thinking').length

describe('its thinking', () => {
  it('goes back with every step while nothing before it changed', async () => {
    let req = first([asked()])
    for (const n of [0, 1, 2]) {
      const out = await run(req)
      expect(thinkingIn(sent(n))).toBe(n)
      req = after(req, out, n)
    }
  })

  it('a tool went (Cancel, Skip): all of it is left out, and later steps keep theirs', async () => {
    const one = first([asked()])
    const two = after(one, await run(one), 0, [], { tools: [tool('one')] })
    const out = await run(two)
    expect(thinkingIn(sent(1))).toBe(0)
    await run(after(two, out, 1))
    expect(thinkingIn(sent(2))).toBe(1)
  })

  it('the last tool went: its calls go as text (the API wants tools with them)', async () => {
    const one = first([asked()])
    await run(after(one, await run(one), 0, [], { tools: [] }))
    expect(JSON.stringify(sent(1))).not.toContain('tool_use')
    expect(JSON.stringify(sent(1))).toContain('[You called one with')
  })

  it('pictures its tools returned don’t push earlier ones out of what was sent', async () => {
    const old: ContextItem = {
      key: 'o',
      role: 'user',
      text: 'Old',
      images: [1, 2].map((n) => image(n))
    }
    const one = first([old, asked([image(3)])])
    await run(after(one, await run(one), 0, [image(4), image(5)]))
    expect(thinkingIn(sent(1))).toBe(1)
    expect(JSON.stringify(sent(1)).match(/"type":"image"/g)).toHaveLength(5)
  })

  it('a photo returned without its location: the original before it goes no more, nor the thinking', async () => {
    const old: ContextItem = { key: 'o', role: 'user', text: 'Old', images: [image(1)] }
    const one = first([old, asked()])
    await run(after(one, await run(one), 0, [image(1, { locationFree: true })]))
    expect(thinkingIn(sent(1))).toBe(0)
    expect(JSON.stringify(sent(1)).match(/"type":"image"/g)).toHaveLength(1)
  })

  it('another model, or a note from another reply: never used', async () => {
    const one = first([asked()])
    const out = await run(one)
    await run(after(one, out, 0, [], { model: 'claude-opus-5-6' }))
    expect(thinkingIn(sent(1))).toBe(0)
    const other = first([{ ...asked(), key: 'v' }], { state: out.state })
    expect(provider.chat.carried(other)).toBeUndefined()
  })
})

describe('what the next step is counted as', () => {
  it('never less than what’s billed: the step before with its thinking, plus what’s new', async () => {
    let req = first([asked()])
    for (const n of [0, 1, 2]) {
      const out = await run(req)
      if (n) {
        const c = provider.chat.carried(req)!
        // Every item but the results since is in the tokens Claude reported.
        expect(req.context.slice(c.from).every((i) => i.role === 'tool')).toBe(true)
        const fresh = Buffer.byteLength(JSON.stringify(req.context.slice(c.from)))
        expect(c.tokens + fresh).toBeGreaterThanOrEqual(inputTotal(fake.billed[n]))
        // The app's own copy alone misses the thinking.
        expect(c.tokens).toBeGreaterThan(n * 700)
      }
      req = after(req, out, n)
    }
  })

  it('no usage reported: its thinking can’t be counted, so it isn’t sent back', async () => {
    fake.setScenario('nousage')
    const one = first([asked()])
    const two = after(one, await run(one), 0)
    expect(provider.chat.carried(two)).toBeUndefined()
    await run(two)
    expect(thinkingIn(sent(1))).toBe(0)
  })
})

describe('Claude’s image limits, before anything is sent', () => {
  /** A PNG header of this size, padded to `bytes`. */
  const png = (w: number, hgt: number, bytes = 100): Uint8Array => {
    const b = Buffer.alloc(Math.max(33, bytes))
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b)
    b.writeUInt32BE(w, 16)
    b.writeUInt32BE(hgt, 20)
    b.set([8, 6, 0, 0, 0], 24)
    return b
  }
  const big = (n: number, w: number, hgt: number, bytes?: number): ContextImage =>
    image(n, { load: async () => png(w, hgt, bytes) })
  const old = (images: ContextImage[]): ContextItem => ({
    key: 'o',
    role: 'user',
    text: 'Old',
    images
  })
  const pictures = (body: Json): number =>
    (JSON.stringify(body).match(/"type":"image"/g) ?? []).length

  it.each([
    ['10 MB', big(1, 100, 100, 7_600_000)],
    ['8,000 pixels', big(1, 8_001, 100)],
    ['its type', image(1, { mime: 'image/avif' })]
  ])('an earlier picture over %s goes as its text line', async (_, img) => {
    const notes: string[] = []
    const c = {
      ...ctx(),
      emit: (e: { type: string; text?: string }) => void (e.text && notes.push(e.text))
    }
    await provider.chat.run(
      first([old([img, big(2, 8_000, 100)]), { ...asked(), text: 'Hi' }] as ContextItem[]),
      c as ChatContext
    )
    expect(pictures(sent(0))).toBe(1)
    expect(JSON.stringify(sent(0))).toContain('[Image img_1]')
    expect(notes.join(' ')).toMatch(/over Claude’s limits/)
  })

  it('one you attached to this message: nothing is sent, not charged', async () => {
    const err = await run(first([asked([big(1, 100, 100, 7_600_000)])])).catch((e: unknown) => e)
    expect(err).toMatchObject({
      charged: 'no',
      info: { title: 'An image is too large for Claude' }
    })
    expect(fake.calls).toHaveLength(0)
  })

  it('a file card is checked at the stricter size when the reply could pass 20 pictures', () => {
    const wide = { mime: 'image/png', bytes: 100, width: 3_001, height: 100 }
    const many = (n: number): ChatRequest =>
      first([asked(Array.from({ length: n }, (_, i) => big(i + 10, 100, 100)))])
    // 4 images a reply may read from your files: 16 + 4 is still 20.
    expect(provider.chat.imageProblem(many(16), wide)).toBeNull()
    expect(provider.chat.imageProblem(many(17), wide)).toMatch(/3,000 pixels/)
    expect(provider.chat.imageProblem(many(17), { ...wide, width: 3_000 })).toBeNull()
  })

  it('more than 20 pictures: 3,000 pixels a side at most', async () => {
    const small = Array.from({ length: 20 }, (_, i) => big(i + 10, 100, 100))
    await run(first([old([big(1, 3_001, 100)]), { ...asked(small), text: 'Hi' } as ContextItem]))
    // Only the chat's newest three go besides the message's own: the old one isn't among them.
    expect(pictures(sent(0))).toBe(20)
    const err = await run(first([asked([...small, big(1, 3_001, 100)])])).catch((e: unknown) => e)
    expect(err).toMatchObject({ charged: 'no' })
    expect(fake.calls).toHaveLength(1)
  })
})
