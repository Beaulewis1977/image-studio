// A Claude reply's own tool steps (1.13.0): its hidden thinking goes back
// only while nothing before it changed, and the next step's bound counts
// everything that's billed. Straight against the fake Claude API, which
// refuses thinking whose conversation changed (on every model).

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkApiBase, guardFetch } from '../src/main/core/net-guard'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { AnthropicClient } from '../src/main/providers/anthropic/client'
import { inputTotal } from '../src/main/providers/anthropic/prices'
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
  const guarded = guardFetch(fetch, () => ({ bases: [base] }))
  const client = new AnthropicClient({
    base,
    fetcher: createFetcher(guarded),
    streamFetcher: createStreamFetcher(guarded),
    getKey: async () => FAKE_ANTHROPIC_KEY
  })
  provider = new AnthropicProvider({ client: () => client, hasKey: () => true })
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
