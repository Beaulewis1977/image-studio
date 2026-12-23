// Claude chats through the whole chat service, against the fake Claude API
// (1.13.0): one request per OK, counted as billed, and nothing run or
// charged twice however a reply ends. Never a real API.

import { afterEach, describe, expect, it } from 'vitest'
import type { Draft, Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { costOf } from '../src/shared/pricing'
import { anthropicPrices, chatUsage } from '../src/main/providers/anthropic/prices'
import {
  chatHarness,
  CLAUDE_CHAT,
  CLAUDE_HAIKU,
  GEMINI_IMAGE,
  OPENAI_CHAT,
  type ChatHarness,
  type HarnessSettings
} from './chat-harness'
import type { AttachedDoc } from '../src/main/edits/uploads'
import { pdf } from './doc-fixtures'
import { harnessChanged, until } from './until'

type Json = Record<string, unknown>

let h: ChatHarness | null = null
afterEach(async () => {
  await h?.close()
  h = null
})

const start = async (name: string, patch: HarnessSettings = {}): Promise<ChatHarness> =>
  (h = await chatHarness(`claude-${name}`, patch, { anthropic: true }))
const posts = (): Json[] =>
  h!.anthropic.calls.filter((c) => c.path === '/v1/messages').map((c) => c.body!)
const reply = (ms: Message[]): Message => ms.findLast((m) => m.role === 'assistant')!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')
const tools = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const claude = (text: string, p: Partial<Draft> = {}): Draft =>
  h!.draft(text, { chatModel: CLAUDE_CHAT, ...p })
const send = async (text: string, p: Partial<Draft> = {}, sid?: string) => {
  const id = sid ?? h!.chat.createSession().id
  await h!.chat.send(id, claude(text, p))
  return { sid: id, a: reply(await h!.idle(id)) }
}
/** What the fake billed for its chat replies, at the app's prices. */
const billedUsd = (model: string): number =>
  h!.anthropic.billed.reduce(
    (s, u) => s + costOf(chatUsage(model, u), { anthropic: anthropicPrices() }).usd,
    0
  )
const chatUsd = (m: Message): number =>
  (m.cost?.lines ?? [])
    .filter((l) => l.model.provider === 'anthropic')
    .reduce((s, l) => s + (l.usd ?? 0), 0)
const limits = (s: Partial<HarnessSettings['spending']>): HarnessSettings => ({ spending: s })

describe('a Claude chat', () => {
  it('General mode: the reply, its request and its cost', async () => {
    await start('general')
    const { a } = await send('Hello there', { mode: 'general', reasoningEffort: 'low' })
    expect(a.status).toBe('done')
    expect(a.text).toBe('Claude heard: Hello there')
    expect(posts()).toHaveLength(1)
    expect(posts()[0]).toMatchObject({
      model: 'claude-sonnet-5-6',
      max_tokens: 128_000,
      stream: true,
      output_config: { effort: 'low' },
      inference_geo: 'global'
    })
    expect(posts()[0]).not.toHaveProperty('tools')
    // Hidden thinking is billed as output: counted, though it's never shown.
    expect(a.cost!.usd).toBeCloseTo(billedUsd('claude-sonnet-5-6'), 12)
    expect(h!.anthropic.billed[0].output_tokens).toBeGreaterThan(700)
  })

  it('a model from before Claude 4.6 gets no inference_geo and no effort', async () => {
    await start('old')
    const { a } = await send('Hi', {
      mode: 'general',
      chatModel: { provider: 'anthropic', model: 'claude-haiku-4-5-20251001' },
      reasoningEffort: 'low'
    })
    expect(a.status).toBe('done')
    expect(posts()[0]).not.toHaveProperty('inference_geo')
    expect(posts()[0]).not.toHaveProperty('output_config')
  })

  it('every message sends the whole chat from the app’s copy, another provider’s replies too', async () => {
    await start('whole')
    const { sid } = await send('First words', { mode: 'general', chatModel: OPENAI_CHAT })
    await send('Second words', { mode: 'general' }, sid)
    const { a } = await send('Third words', { mode: 'general' }, sid)
    expect(a.status).toBe('done')
    const msgs = posts()[1].messages as { role: string }[]
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user'])
    expect(JSON.stringify(msgs)).toContain('First words')
  })

  it('mix and match: Claude makes an image with Gemini and one with OpenAI, each step counted once', async () => {
    await start('mix')
    const { sid, a } = await send('Draw a fox', { imageModel: GEMINI_IMAGE })
    expect(a.status).toBe('done')
    expect(images(a).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(posts()).toHaveLength(2)
    expect((posts()[0].tools as Json[]).every((t) => !('strict' in t))).toBe(true)
    expect(chatUsd(a)).toBeCloseTo(billedUsd('claude-sonnet-5-6'), 12)
    const next = await send('Draw an owl', {}, sid)
    expect(images(next.a).filter((i) => i.status === 'done')).toHaveLength(1)
    expect(posts()).toHaveLength(4)
  })
})

describe('a PDF Claude doesn’t take (review 1, 8)', () => {
  const HAIKU_45 = { provider: 'anthropic', model: 'claude-haiku-4-5-20251001' }

  it('over its pages: refused and not charged, and the reply says what to do', async () => {
    await start('pdf-pages', limits({ askAboveUsd: 1_000 }))
    const doc = ((await h!.uploads.add(pdf(101), 'Long.pdf')) as AttachedDoc).asset.id
    const { sid, a } = await send('Sum it up', {
      mode: 'general',
      chatModel: HAIKU_45,
      files: [doc]
    })
    expect([a.status, a.charged]).toEqual(['failed', 'no'])
    expect(a.error!.title).toMatch(/has a PDF/)
    expect(a.error!.message).toMatch(/at most 100 PDF pages/)
    expect(a.error!.message).toMatch(/Remove the PDF, branch from a message before it, or pick/)
    // It goes with the next message too: the same refusal, the same advice.
    const next = await send('And now?', { mode: 'general', chatModel: HAIKU_45 }, sid)
    expect(next.a.error!.message).toMatch(/branch from a message before it/)
    // Another model takes it (600 pages).
    const other = await send('And you?', { mode: 'general' }, sid)
    expect(other.a.status).toBe('done')
  })

  it('a chat without a PDF: Anthropic’s words as they were', async () => {
    await start('no-pdf')
    h!.anthropic.setScenario('echo')
    const { a } = await send('Hi', { mode: 'general' })
    expect(a.error!.title).toBe('Anthropic refused the request')
    expect(a.error!.message).not.toMatch(/PDF/)
  })
})

describe('one OK, one request', () => {
  it.each([
    ['busy', 'rate_limit'],
    ['overloaded', 'overloaded'],
    ['broke', 'credit_exhausted'],
    ['capped', 'spend_limit'],
    ['invalid', 'invalid_key']
  ])('%s: never sent again, not charged', async (scenario, kind) => {
    await start(scenario, limits({ dailyCap: { enabled: true, usd: 5 } }))
    h!.anthropic.setScenario(scenario)
    const { a } = await send('Hi', { mode: 'general' })
    expect([a.status, a.error?.kind, a.charged]).toEqual(['failed', kind, 'no'])
    expect(posts()).toHaveLength(1)
    const t = h!.spend.today()
    expect([t.spent, t.reserved]).toEqual([0, 0])
  })

  it.each(['midstream', 'cutoff'])('%s: may have been charged, its hold stays', async (s) => {
    await start(s, limits({ dailyCap: { enabled: true, usd: 5 } }))
    h!.anthropic.setScenario(s)
    const { a } = await send('Hi', { mode: 'general' })
    expect(a.charged).toBe('maybe')
    expect(posts()).toHaveLength(1)
    expect(h!.spend.today().spent + h!.spend.today().reserved).toBeGreaterThan(0.1)
  })

  it('Stop keeps the whole hold: what Claude made by then isn’t known', async () => {
    await start('stop', limits({ dailyCap: { enabled: true, usd: 5 } }))
    h!.anthropic.setScenario('hold')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, claude('Hi', { mode: 'general' }))
    await until(
      'its first words',
      async () => !!reply(await h!.messages(s.id))?.text,
      harnessChanged(h!)
    )
    const held = h!.spend.today().reserved
    await h!.chat.stop(s.id)
    const a = reply(await h!.idle(s.id))
    expect([a.status, a.charged]).toEqual(['stopped', 'maybe'])
    const t = h!.spend.today()
    expect(t.spent + t.reserved).toBeCloseTo(held, 10)
    expect(posts()).toHaveLength(1)
  })

  it('the app closes in the middle: interrupted, never picked up or sent again by itself', async () => {
    await start('restart')
    h!.anthropic.setScenario('hold')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, claude('Hi', { mode: 'general' }))
    await until(
      'its first words',
      async () => !!reply(await h!.messages(s.id))?.text,
      harnessChanged(h!)
    )
    await h!.restart({ kill: true })
    const a = reply(await h!.idle(s.id))
    expect([a.status, a.charged]).toEqual(['interrupted', 'maybe'])
    expect(posts()).toHaveLength(1)
  })
})

describe('the gate', () => {
  it('the daily cap holds a long prompt at the dearest price you set (review 1, 2)', async () => {
    await start('cap-overrides', limits({ dailyCap: { enabled: true, usd: 0.2 }, askAboveUsd: 9 }))
    // Haiku 5.5's normal output raised over its long-prompt one ($2.50).
    h!.registry.setPriceOverrides((id) =>
      id === 'anthropic' ? [{ model: CLAUDE_HAIKU.model, unit: 'output_token', usd: 5 }] : undefined
    )
    const { a } = await send('€'.repeat(40_000), { mode: 'general', chatModel: CLAUDE_HAIKU })
    expect(a.status).toBe('done')
    const most = Number(posts()[0].max_tokens)
    // Its real input is under the 100,000 step, where output costs $5.
    const { input_tokens, cache_creation_input_tokens } = h!.anthropic.billed[0]
    const bill = costOf(
      chatUsage(CLAUDE_HAIKU.model, {
        input_tokens,
        cache_creation_input_tokens,
        output_tokens: most
      }),
      h!.registry.prices()
    )
    expect(input_tokens + cache_creation_input_tokens).toBeLessThan(100_000)
    expect(bill.usd).toBeLessThanOrEqual(0.2)
  })

  it('a limit changed after the gate: the final check sends nothing', async () => {
    await start('final')
    const held = h!.holdKey('anthropic')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, claude('Hi', { mode: 'general' }))
    await held.reached
    h!.settings.spending.askAboveUsd = 0.01
    held.release()
    const a = reply(await h!.idle(s.id))
    expect(a.error?.title).toBe('Your limits changed')
    expect(a.charged).toBe('no')
    expect(posts()).toHaveLength(0)
  })

  it('over the ask-above limit it waits, and only this card’s OK sends it, once', async () => {
    await start('card', limits({ askAboveUsd: 0.000001 }))
    const s = h!.chat.createSession()
    const sent = await h!.chat.send(s.id, claude('Hi', { mode: 'general' }))
    const waiting = async () => (await h!.messages(s.id)).find((m) => m.role === 'user')!
    await until('its card', async () => !!(await waiting()).confirm?.card, harnessChanged(h!))
    void sent
    const id = (await waiting()).id
    await expect(h!.chat.confirm(s.id, id, null, true, undefined, 'another-card')).rejects.toThrow(
      /card changed/
    )
    expect(posts()).toHaveLength(0)
    await h!.ok(s.id, id)
    expect(reply(await h!.idle(s.id)).status).toBe('done')
    expect(posts()).toHaveLength(1)
  })

  it('the daily cap limits the reply (max_tokens), and what’s held covers what’s billed', async () => {
    await start('cap', limits({ dailyCap: { enabled: true, usd: 0.5 } }))
    const { a } = await send('Hi', { mode: 'general' })
    const max = posts()[0].max_tokens as number
    expect(max).toBeLessThan(50_000)
    expect(max).toBeGreaterThan(1_000)
    expect(a.cost!.usd).toBeLessThan(0.5)
  })
})

describe('how a reply can end', () => {
  it.each(['nousage', 'halfusage'])('%s: counts what was held, never $0', async (s) => {
    await start(s)
    h!.anthropic.setScenario(s)
    const { a } = await send('Hi', { mode: 'general' })
    expect(a.status).toBe('done')
    expect(a.cost!.usd).toBeGreaterThan(0)
    expect(a.cost!.estimated).toBe(true)
    expect(a.notices?.join(' ')).toMatch(/didn’t report/)
  })

  it.each([
    ['cutcall', /output limit/],
    ['refusal', /declined this \(bio\)/]
  ])('%s: the tool call it left is never run, and it’s counted as billed', async (s, says) => {
    await start(s)
    h!.anthropic.setScenario(s)
    const { a } = await send('Draw a fox')
    expect(tools(a)).toHaveLength(0)
    expect(images(a)).toHaveLength(0)
    expect(posts()).toHaveLength(1)
    expect(a.notices?.join(' ')).toMatch(says)
    expect(a.cost!.usd).toBeCloseTo(billedUsd('claude-sonnet-5-6'), 12)
  })

  it('refused before any output: said plainly, never in Anthropic’s own words', async () => {
    await start('refused')
    h!.anthropic.setScenario('refused')
    const { a } = await send('Hi', { mode: 'general' })
    expect(a.notices?.join(' ')).toMatch(/declined this \(cyber\)/)
    expect(JSON.stringify(a)).not.toContain('"No."')
  })

  it('a stream that goes quiet is cut off (may have been charged)', async () => {
    h = await chatHarness('claude-quiet', {}, { anthropic: { quietMs: 60 } })
    h.anthropic.setScenario('hold')
    const { a } = await send('Hi', { mode: 'general', chatModel: CLAUDE_HAIKU })
    expect(a.charged).toBe('maybe')
    expect(posts()).toHaveLength(1)
  })

  it('a key echoed in an error is never shown or kept', async () => {
    await start('echo')
    h!.anthropic.setScenario('echo')
    const { a } = await send('Hi', { mode: 'general' })
    expect(a.error?.kind).toBe('bad_request')
    expect(JSON.stringify(a)).not.toContain('0123456789abcdef')
  })
})

describe('prompt caching', () => {
  it('a tool step and a follow-up read what was sent before; each part costs its own price', async () => {
    await start('cache')
    const { sid, a } = await send('Draw a fox', { imageModel: GEMINI_IMAGE })
    expect(posts().every((b) => (b.cache_control as Json | undefined)?.type === 'ephemeral')).toBe(
      true
    )
    const [one, two] = h!.anthropic.billed
    expect(one.cache_read_input_tokens).toBe(0)
    expect(two.cache_read_input_tokens).toBe(one.cache_creation_input_tokens)
    expect(two.cache_creation_input_tokens).toBeGreaterThan(0)
    expect(chatUsd(a)).toBeCloseTo(billedUsd('claude-sonnet-5-6'), 12)
    const units = new Set(a.cost!.lines.map((l) => l.unit))
    expect([...units]).toEqual(expect.arrayContaining(['cached_input_token', 'cache_write_token']))
    await send('Thanks', { mode: 'general' }, sid)
    expect(h!.anthropic.billed).toHaveLength(3)
  })

  it('the estimate never assumes a cache hit', async () => {
    await start('cache-est')
    const { sid } = await send('Hello', { mode: 'general' })
    const est = await h!.chat.estimate(sid, claude('Hello again', { mode: 'general' }))
    const units = est.cost.lines.map((l) => l.unit)
    expect(units).toContain('cache_write_token')
    expect(units).not.toContain('cached_input_token')
  })
})
