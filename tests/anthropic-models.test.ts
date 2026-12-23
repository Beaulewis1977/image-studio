// Which Claude models are offered (1.13.0): the mapped ones the key's list
// has, active ones the map doesn't know as "New · price not set" (1.9.0's
// rules), and never one that's being retired and isn't mapped.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { anthropicPrices } from '../src/main/providers/anthropic/prices'
import { CHAT_ROWS } from '../src/main/providers/anthropic/capabilities'
import { chatHarness, type ChatHarness, type HarnessSettings } from './chat-harness'
import { harnessChanged, until } from './until'

let h: ChatHarness | null = null
afterEach(async () => {
  await h?.close()
  h = null
})
const start = async (name: string, patch: HarnessSettings = {}): Promise<ChatHarness> =>
  (h = await chatHarness(`claude-models-${name}`, patch, { anthropic: true }))
const claude = () => h!.registry.get('anthropic')!
const ids = () =>
  claude()
    .models()
    .map((m) => m.ref.model)
const NOVA = { provider: 'anthropic', model: 'claude-nova-6' }
const reply = (ms: Message[]): Message | undefined => ms.findLast((m) => m.role === 'assistant')
const chats = () => h!.anthropic.calls.filter((c) => c.path === '/v1/messages')

describe('the models list', () => {
  it('every page is read; listed ones only; Opus 4.5 (being retired, not mapped) isn’t offered', async () => {
    await start('list')
    expect(h!.anthropic.calls.filter((c) => c.path === '/v1/models')).toHaveLength(2)
    expect(ids()).toContain('claude-opus-5-6')
    expect(ids()).toContain('claude-haiku-4-5-20251001')
    expect(ids()).not.toContain('claude-opus-4-8')
    expect(ids()).not.toContain('claude-opus-4-5-20251101')
    const opus = claude()
      .models()
      .find((m) => m.ref.model === 'claude-opus-5-6')!
    expect(opus.known).toBe(true)
    expect(opus.image).toBeUndefined()
    expect(opus.chat!.efforts!.default).toBe('medium')
    expect(opus.priceHint).toBe('$4 in · $20 out / 1M tokens')
  })

  it('every mapped model has prices', () => {
    const priced = new Set(anthropicPrices().entries.map((e) => e.model))
    expect(CHAT_ROWS.filter((r) => !priced.has(r.id))).toEqual([])
  })

  it('a refused key: the error is kept, and nothing is lost', async () => {
    await start('refused')
    h!.anthropic.setScenario('invalid')
    await claude().refreshModels()
    expect(claude().modelsError()?.kind).toBe('invalid_key')
    expect(ids()).toContain('claude-opus-5-6')
  })
})

describe('a new Claude model', () => {
  it('no prices: no tools, every message asks, and with the daily cap on it isn’t sent', async () => {
    await start('new')
    const nova = h!.registry.model(NOVA)!
    expect([nova.known, nova.chat!.functionTools, nova.chat!.pdfInput]).toEqual([
      false,
      false,
      false
    ])
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hi', { mode: 'general', chatModel: NOVA }))
    await until(
      'its card',
      async () => !!(await h!.messages(s.id)).find((m) => m.confirm?.card),
      harnessChanged(h!)
    )
    expect(chats()).toHaveLength(0)
    h!.settings.spending.dailyCap = { enabled: true, usd: 5 }
    const est = await h!.chat.estimate(s.id, h!.draft('Hi', { mode: 'general', chatModel: NOVA }))
    expect(est.confirm?.reason).toBe('daily-cap')
  })

  it('no prices and no usage reported: its cost stays unknown, never $0 (review 1, 5)', async () => {
    await start('new-nousage')
    h!.anthropic.setScenario('nousage')
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, h!.draft('Hi', { mode: 'general', chatModel: NOVA }))
    const waiting = async () => (await h!.messages(s.id)).find((m) => m.confirm?.card)
    await until('its card', async () => !!(await waiting()), harnessChanged(h!))
    await h!.ok(s.id, (await waiting())!.id)
    const a = reply(await h!.idle(s.id))!
    expect(a.status).toBe('done')
    expect(chats()).toHaveLength(1)
    expect(a.cost!.unknown).toBe(true)
    expect(a.cost!.lines.map((l) => l.usd)).toEqual([null])
    // The Billing page counts it as a request with no price set.
    expect(h!.spend.unpricedIn({ start: 0, end: Date.now() + 60_000 })).toEqual({ anthropic: 1 })
    expect(h!.db.sessions.get(s.id)!.costUnknown).toBe(true)
  })

  it('with your prices it’s used like the others, with no effort, and counted at them', async () => {
    const mine = { inputUsd: 3, outputUsd: 15, tools: true, vision: true, maxOutput: 8_000 }
    await start('priced', { models: { added: { 'anthropic:claude-nova-6': mine }, hidden: [] } })
    const s = h!.chat.createSession()
    await h!.chat.send(
      s.id,
      h!.draft('Hi', { mode: 'general', chatModel: NOVA, reasoningEffort: 'high' })
    )
    const a = reply(await h!.idle(s.id))!
    expect(a.status).toBe('done')
    expect(a.cost!.usd).toBeGreaterThan(0)
    const body = chats()[0].body!
    expect(body.max_tokens).toBe(8_000)
    expect(body).not.toHaveProperty('output_config')
  })
})
