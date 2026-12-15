// The Model manager (1.9.0): your prices for new chat models (settings,
// price tables, bounds). The send path, hiding and fallback have their own
// tests below in this file as they're built. Fake servers only.

import { readFile, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { applySettingsPatch, loadSettings } from '../src/shared/settings-schema'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { costOf } from '../src/shared/pricing'
import { newModelInfo, NEW_MODEL_DEFAULTS } from '../src/shared/new-models'
import { boundChat as boundOpenAI } from '../src/main/providers/openai/prices'
import { boundChat as boundGemini } from '../src/main/providers/gemini/prices'
import type { ConfirmNeed, Message } from '../src/shared/chat'
import { IMAGE_NOT_SENT } from '../src/main/providers/context-images'
import type { JobRecord } from '../src/main/chat/jobs'
import { messagesPath } from '../src/main/chat/session-log'
import { chatHarness, GEMINI_VIDEO, type ChatHarness } from './chat-harness'
import { photo } from './edit-fixtures'
import { harnessChanged, until } from './until'

const NOVA = { provider: 'openai', model: 'gpt-7-nova' }
const G5 = { provider: 'google', model: 'gemini-5-flash' }

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

describe('your entries for new chat models (settings)', () => {
  it('a settings file from before 1.9.0 loads with none', () => {
    const old = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>
    delete old.models
    expect(loadSettings(old).models).toEqual({ added: {}, hidden: [] })
    // Nothing hidden yet: an empty list.
    expect(loadSettings({ ...old, models: { added: {} } }).models.hidden).toEqual([])
  })

  it('a price must be more than $0; blank is unknown', () => {
    const entry = { ...NEW_MODEL_DEFAULTS, inputUsd: 8, outputUsd: 40 }
    const ok = applySettingsPatch(DEFAULT_SETTINGS, {
      models: { added: { 'openai:gpt-7-nova': entry } }
    })
    expect(ok.models.added['openai:gpt-7-nova']).toEqual(entry)
    expect(() =>
      applySettingsPatch(DEFAULT_SETTINGS, {
        models: { added: { 'openai:gpt-7-nova': { ...entry, inputUsd: 0 } } }
      })
    ).toThrow(/inputUsd/)
    expect(
      applySettingsPatch(DEFAULT_SETTINGS, {
        models: { added: { 'openai:gpt-7-nova': { ...entry, outputUsd: null } } }
      }).models.added['openai:gpt-7-nova'].outputUsd
    ).toBeNull()
  })

  it('Longest reply is at least 16 tokens (round 1: P1 #3)', () => {
    const patch = (maxOutput: number) => ({
      models: { added: { 'openai:gpt-7-nova': { ...NEW_MODEL_DEFAULTS, maxOutput } }, hidden: [] }
    })
    expect(() => applySettingsPatch(DEFAULT_SETTINGS, patch(15))).toThrow(/maxOutput/)
    expect(
      applySettingsPatch(DEFAULT_SETTINGS, patch(16)).models.added['openai:gpt-7-nova'].maxOutput
    ).toBe(16)
  })

  it('one entry per family: one under a dated id is refused, and dropped from a file (round 2: P2 #6)', () => {
    const entry = { ...NEW_MODEL_DEFAULTS, inputUsd: 8, outputUsd: 40 }
    const patch = (added: Record<string, typeof entry>) => ({ models: { added, hidden: [] } })
    expect(() =>
      applySettingsPatch(DEFAULT_SETTINGS, patch({ 'openai:gpt-7-nova-2026-12-08': entry }))
    ).toThrow(/models\.added\.openai:gpt-7-nova-2026-12-08: A dated model has no entry/)
    // With its family's beside it: still refused (it would never be used).
    expect(() =>
      applySettingsPatch(
        DEFAULT_SETTINGS,
        patch({ 'openai:gpt-7-nova': entry, 'google:gemini-5-flash-2026-12-01': entry })
      )
    ).toThrow(/A dated model has no entry/)
    expect(
      applySettingsPatch(DEFAULT_SETTINGS, patch({ 'openai:gpt-7-nova': entry })).models.added
    ).toEqual({ 'openai:gpt-7-nova': entry })
    // A file with one (an earlier 1.9.0 build) loads without it, keeping the
    // rest; hiding stays per id (a dated copy can be hidden on its own).
    const file = {
      ...structuredClone(DEFAULT_SETTINGS),
      models: {
        added: {
          'openai:gpt-7-nova': entry,
          'openai:gpt-7-nova-2026-12-08': { ...entry, inputUsd: 99 }
        },
        hidden: ['openai:gpt-7-nova-2026-12-08']
      }
    }
    expect(loadSettings(file).models).toEqual({
      added: { 'openai:gpt-7-nova': entry },
      hidden: ['openai:gpt-7-nova-2026-12-08']
    })
  })

  it('what it can do follows your entry (images only when ticked; never tools, PDFs or effort)', () => {
    const m = newModelInfo(NOVA, {
      ...NEW_MODEL_DEFAULTS,
      inputUsd: 8,
      outputUsd: 40,
      vision: true
    })
    expect(m.priceHint).toBe('$8 in · $40 out / 1M tokens (your prices)')
    expect(m.chat).toEqual({
      streaming: true,
      maxOutputTokens: 4096,
      functionTools: false,
      imageInput: true,
      pdfInput: false
    })
  })
})

describe('prices for new chat models', () => {
  it('OpenAI: input, cached input at your input price, cache writes at 1.25×, output', async () => {
    h = await chatHarness('mm-prices')
    h.settings.models.added = {
      'openai:gpt-7-nova': { ...NEW_MODEL_DEFAULTS, inputUsd: 8, outputUsd: 40 },
      'google:gemini-5-flash': { ...NEW_MODEL_DEFAULTS, inputUsd: 0.5, outputUsd: 3 },
      // A mapped model: the bundled price wins (yours goes after it).
      'openai:gpt-6.2-sol': { ...NEW_MODEL_DEFAULTS, inputUsd: 99, outputUsd: 99 }
    }
    const tables = h.registry.prices()
    const line = (model: typeof NOVA, unit: string, quantity: number) => ({
      category: 'chat' as const,
      model,
      unit: unit as never,
      quantity
    })
    const usd = (model: typeof NOVA, unit: string): number =>
      costOf([line(model, unit, 1_000_000)], tables).usd
    expect(usd(NOVA, 'input_token')).toBe(8)
    expect(usd(NOVA, 'cached_input_token')).toBe(8)
    expect(usd(NOVA, 'cache_write_token')).toBe(10)
    expect(usd(NOVA, 'output_token')).toBe(40)
    // Its dated snapshot uses the family's prices.
    expect(usd({ ...NOVA, model: 'gpt-7-nova-2026-12-08' }, 'output_token')).toBe(40)
    expect(usd(G5, 'input_token')).toBe(0.5)
    expect(usd(G5, 'output_token')).toBe(3)
    expect(usd({ provider: 'openai', model: 'gpt-6.2-sol' }, 'input_token')).toBe(2)
    // The picker shows them.
    const nova = h.registry.model(NOVA)!
    expect(nova.priceHint).toMatch(/\$8 in · \$40 out/)
    // Not entered: unknown, never $0.
    h.settings.models.added = {}
    expect(costOf([line(NOVA, 'input_token', 1000)], h.registry.prices()).unknown).toBe(true)
  })

  it('bounds: every input token as a cache write (OpenAI); none past the known rates', () => {
    const size = { bytes: 1000, items: 2, images: [] }
    expect(boundOpenAI('gpt-7-nova', size)?.find((l) => l.unit !== 'output_token')?.unit).toBe(
      'cache_write_token'
    )
    expect(boundOpenAI('gpt-7-nova', { ...size, bytes: 272_001 })).toBeNull()
    // A mapped model keeps its long-context bound.
    expect(boundOpenAI('gpt-6.2-sol', { ...size, bytes: 300_000 })).not.toBeNull()
    expect(boundGemini('gemini-5-flash', size)).not.toBeNull()
    expect(boundGemini('gemini-5-flash', { ...size, bytes: 200_001 })).toBeNull()
    expect(boundGemini('gemini-4-neon', { ...size, bytes: 300_000 })).not.toBeNull()
  })
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const posts = (): { path: string; body: Record<string, unknown> }[] =>
  h!.fake.responses.bodies.filter((b) => b.path === '/v1/responses') as never

/** The session's first message waiting for an OK. */
async function waitingOk(sid: string): Promise<{ id: string; confirm: ConfirmNeed }> {
  let w: { id: string; confirm: ConfirmNeed } | undefined
  await until(
    'a message waits for an OK',
    async () => {
      w = (await h!.chat.waiting(sid))[0]
      if (!w) throw new Error('not yet')
    },
    harnessChanged(h!)
  )
  return w!
}

const CAP_OFF = { spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } } }

describe('one saved entry per new model (round 1: P1 #2, P2 #10)', () => {
  const SNAP = { provider: 'openai', model: 'gpt-7-nova-2026-12-08' }
  const line = (model: typeof NOVA, unit: string) => ({
    category: 'chat' as const,
    model,
    unit: unit as never,
    quantity: 1_000_000
  })

  it('a dated copy uses its family’s entry: the picker and the gate agree', async () => {
    h = await chatHarness('mm-entry-snapshot', CAP_OFF)
    h.settings.models.added = {
      'openai:gpt-7-nova': { ...NEW_MODEL_DEFAULTS, inputUsd: 8, outputUsd: 40 },
      // An entry of its own (cleared prices): ignored.
      'openai:gpt-7-nova-2026-12-08': { ...NEW_MODEL_DEFAULTS, tools: true }
    }
    const snap = h.registry.model(SNAP)!
    const priced = !costOf([line(SNAP, 'output_token')], h.registry.prices()).unknown
    expect(snap.priceHint).toBe('$8 in · $40 out / 1M tokens (your prices)')
    expect(priced).toBe(true)
    expect(snap.chat?.functionTools).toBe(false)
  })

  it('one price only: fully unpriced (no partial hold, no per-unit price)', async () => {
    h = await chatHarness('mm-entry-partial', CAP_OFF)
    h.settings.models.added = { 'openai:gpt-7-nova': { ...NEW_MODEL_DEFAULTS, inputUsd: 8 } }
    const tables = h.registry.prices()
    expect(costOf([line(NOVA, 'input_token')], tables)).toMatchObject({ usd: 0, unknown: true })
    const s = h.chat.createSession()
    const est = await h.chat.estimate(s.id, h.draft('Say hi', { chatModel: NOVA, mode: 'general' }))
    expect(est.cost).toMatchObject({ usd: 0, unknown: true })
  })
})

describe('a new chat model with no price set (the unknown-price send path)', () => {
  it('OpenAI: asks first, holds nothing, then sends only what every model takes', async () => {
    h = await chatHarness('mm-unknown-openai', CAP_OFF)
    const s = h.chat.createSession()
    const m = await h.chat.send(s.id, h.draft('Say hi', { chatModel: NOVA, mode: 'general' }))
    const w = await waitingOk(s.id)
    expect(w.confirm).toMatchObject({ reason: 'unknown-price' })
    expect(w.confirm.message).toMatch(/^Price not set: this request isn’t counted in your budgets/)
    // Nothing sent or held before the OK.
    expect(posts()).toHaveLength(0)
    expect(h.spend.today()).toEqual({ spent: 0, reserved: 0 })
    await h.chat.confirm(s.id, m.id, null, true)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(posts()).toHaveLength(1)
    const body = posts()[0].body
    // No reasoning, tools, tool_choice, max_tool_calls, background or chaining.
    expect(Object.keys(body).sort()).toEqual(
      ['input', 'max_output_tokens', 'model', 'store', 'stream'].sort()
    )
    expect(body).toMatchObject({
      model: 'gpt-7-nova',
      store: false,
      stream: true,
      max_output_tokens: 4096
    })
    // Recorded with no price (never $0), and nothing counted in the budgets.
    expect(a.cost?.unknown).toBe(true)
    expect(h.spend.today()).toEqual({ spent: 0, reserved: 0 })
    // The next message asks again (no tools: one OK, one request).
    const m2 = await h.chat.send(s.id, h.draft('Again', { chatModel: NOVA, mode: 'general' }))
    expect((await waitingOk(s.id)).confirm.reason).toBe('unknown-price')
    await h.chat.confirm(s.id, m2.id, null, true)
    await h.idle(s.id)
    expect(posts()).toHaveLength(2)
    expect(posts()[1].body.previous_response_id).toBeUndefined()
  })

  it('Gemini: the same, with no thinking level or tools', async () => {
    h = await chatHarness('mm-unknown-gemini', CAP_OFF)
    const s = h.chat.createSession()
    const m = await h.chat.send(
      s.id,
      h.draft('Say hi', {
        chatModel: G5,
        mode: 'chat',
        imageModel: { provider: 'google', model: 'gemini-nano-banana-3' }
      })
    )
    expect((await waitingOk(s.id)).confirm.reason).toBe('unknown-price')
    await h.chat.confirm(s.id, m.id, null, true)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const body = h.gemini.bodies.at(-1)!
    expect(Object.keys(body).sort()).toEqual(
      ['generation_config', 'input', 'model', 'store', 'stream', 'system_instruction'].sort()
    )
    expect(body).toMatchObject({
      model: 'gemini-5-flash',
      store: false,
      stream: true,
      generation_config: { max_output_tokens: 4096 }
    })
    // Chat mode with an image model, but no tools: it says it can't make images.
    expect(JSON.stringify(a.notices)).toMatch(/can’t use image tools/)
  })

  it("with the daily cap on it's a hard stop: nothing is sent", async () => {
    h = await chatHarness('mm-unknown-cap', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 1 } }
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Say hi', { chatModel: NOVA, mode: 'general' }))
    expect((await waitingOk(s.id)).confirm).toMatchObject({ reason: 'daily-cap', blocked: true })
    expect(posts()).toHaveLength(0)
  })

  it('from the phone it waits for the PC, even with Confirm on PC off', async () => {
    h = await chatHarness('mm-unknown-phone', CAP_OFF, {
      phonePolicy: () => ({ confirmOnPc: false })
    })
    const s = h.chat.createSession()
    const m = await h.chat.send(
      s.id,
      h.draft('Say hi', { chatModel: NOVA, mode: 'general' }),
      'phone'
    )
    expect((await waitingOk(s.id)).confirm).toMatchObject({ reason: 'unknown-price', pcOnly: true })
    await expect(h.chat.confirm(s.id, m.id, null, true, 'phone')).rejects.toThrow()
    expect(posts()).toHaveLength(0)
  })

  it("an image goes as its text line to a model that can't read it; with Sees images, as pixels", async () => {
    h = await chatHarness('mm-unknown-vision', CAP_OFF)
    const pic = (await h.uploads.add(photo(64, 64), 'dot.png')).asset
    const withPic = { attachments: [{ assetId: pic.id, role: 'reference' as const }] }
    const s = h.chat.createSession()
    const m = await h.chat.send(
      s.id,
      h.draft('What is this?', { chatModel: NOVA, mode: 'general', ...withPic })
    )
    await waitingOk(s.id)
    await h.chat.confirm(s.id, m.id, null, true)
    const a = reply(await h.idle(s.id))
    expect(a.notices).toContain(IMAGE_NOT_SENT)
    expect(JSON.stringify(posts()[0].body)).not.toContain('input_image')
    expect(JSON.stringify(posts()[0].body)).toContain('[Image ')
    h.settings.models.added = { 'openai:gpt-7-nova': { ...NEW_MODEL_DEFAULTS, vision: true } }
    const m2 = await h.chat.send(
      s.id,
      h.draft('And this?', { chatModel: NOVA, mode: 'general', ...withPic })
    )
    await waitingOk(s.id)
    await h.chat.confirm(s.id, m2.id, null, true)
    expect(reply(await h.idle(s.id)).notices ?? []).not.toContain(IMAGE_NOT_SENT)
    expect(JSON.stringify(posts()[1].body)).toContain('input_image')
  })

  it('with the models list not read (a key switch cleared it): still a new model’s limits (round 1: P1 #4)', async () => {
    h = await chatHarness('mm-unread', CAP_OFF)
    h.openaiModels.clear()
    const pic = (await h.uploads.add(photo(64, 64), 'dot.png')).asset
    const s = h.chat.createSession()
    const m = await h.chat.send(
      s.id,
      h.draft('What is this?', {
        chatModel: NOVA,
        mode: 'general',
        attachments: [{ assetId: pic.id, role: 'reference' as const }]
      })
    )
    expect((await waitingOk(s.id)).confirm.reason).toBe('unknown-price')
    await h.chat.confirm(s.id, m.id, null, true)
    await h.idle(s.id)
    const body = posts()[0].body
    expect(body).toMatchObject({ store: false, max_output_tokens: 4096 })
    expect(body.background).toBeUndefined()
    expect(JSON.stringify(body)).not.toContain('input_image')
  })

  it('a cut stream is never picked up again, after a restart either', async () => {
    h = await chatHarness('mm-unknown-cut', CAP_OFF)
    h.key.value = 'sk-fake-drop_mid-chattestchat01'
    const s = h.chat.createSession()
    const m = await h.chat.send(s.id, h.draft('Say hi', { chatModel: NOVA, mode: 'general' }))
    await waitingOk(s.id)
    await h.chat.confirm(s.id, m.id, null, true)
    const a = reply(await h.idle(s.id))
    expect(a.status).not.toBe('done')
    // A restart recovers as the app does (round 1: P2 #8), then Retry.
    await h.restart()
    await h.chat.recover()
    await h.idle(s.id)
    const gets = () =>
      h!.fake.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/v1/responses/'))
    expect(gets()).toHaveLength(0)
    const cut = reply(await h.messages(s.id))
    expect(cut.status).not.toBe('done')
    await h.chat.retry(s.id, cut.id)
    // It asks first (it may have been charged); nothing is read back by its id.
    expect(reply(await h.messages(s.id)).confirm?.reason).toBe('may-charge-again')
    expect(gets()).toHaveLength(0)
    expect(posts()).toHaveLength(1)
  })

  it('with prices: no ask under your limit, and the cap sends at most the Longest reply', async () => {
    h = await chatHarness('mm-priced', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    h.settings.models.added = {
      'openai:gpt-7-nova': { ...NEW_MODEL_DEFAULTS, inputUsd: 8, outputUsd: 40, maxOutput: 2000 }
    }
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Say hi', { chatModel: NOVA, mode: 'general' }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.cost?.unknown).toBe(false)
    expect(a.cost?.usd).toBeGreaterThan(0)
    expect(posts()[0].body.max_output_tokens).toBe(2000)
  })
})

describe('tools for new chat models (your tick, and both prices)', () => {
  it('the tick does nothing until both prices are entered', () => {
    const ticked = { ...NEW_MODEL_DEFAULTS, tools: true }
    expect(newModelInfo(NOVA, ticked).chat?.functionTools).toBe(false)
    expect(newModelInfo(NOVA, { ...ticked, inputUsd: 8 }).chat?.functionTools).toBe(false)
    expect(newModelInfo(NOVA, { ...ticked, inputUsd: 8, outputUsd: 40 }).chat?.functionTools).toBe(
      true
    )
    expect(
      newModelInfo(NOVA, { ...NEW_MODEL_DEFAULTS, inputUsd: 8, outputUsd: 40 }).chat?.functionTools
    ).toBe(false)
  })

  it("a priced new OpenAI model makes images through the app's tools, sent without strict", async () => {
    h = await chatHarness('mm-tools', CAP_OFF)
    h.settings.models.added = {
      'openai:gpt-7-nova': { ...NEW_MODEL_DEFAULTS, inputUsd: 8, outputUsd: 40, tools: true }
    }
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Draw a red fox', {
        chatModel: NOVA,
        mode: 'chat',
        imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' }
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const first = posts()[0].body
    const tools = first.tools as { name: string; type: string; strict?: boolean }[]
    // The app's own tools (never OpenAI's built-in image tool), without strict.
    expect(tools.map((t) => t.type)).not.toContain('image_generation')
    expect(tools.map((t) => t.name)).toContain('create_image')
    expect(tools.every((t) => t.strict === undefined)).toBe(true)
    expect(first.reasoning).toBeUndefined()
    // The image came from the Images API (the app's tool), at its own price.
    expect(h.fake.calls.some((c) => c.path === '/v1/images/generations')).toBe(true)
    expect(a.cost?.unknown).toBe(false)
  })

  it('with tools on, an image it can’t read still gets the note (round 1: P3 #14)', async () => {
    h = await chatHarness('mm-tools-note', CAP_OFF)
    h.settings.models.added = {
      'openai:gpt-7-nova': { ...NEW_MODEL_DEFAULTS, inputUsd: 8, outputUsd: 40, tools: true }
    }
    const pic = (await h.uploads.add(photo(64, 64), 'dot.png')).asset
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('What is this?', {
        chatModel: NOVA,
        mode: 'chat',
        attachments: [{ assetId: pic.id, role: 'reference' as const }]
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.notices).toContain(IMAGE_NOT_SENT)
    expect(JSON.stringify(posts()[0].body)).not.toContain('input_image')
  })

  it('ticked but unpriced: no tools are sent (one OK, one request)', async () => {
    h = await chatHarness('mm-tools-unpriced', CAP_OFF)
    h.settings.models.added = { 'openai:gpt-7-nova': { ...NEW_MODEL_DEFAULTS, tools: true } }
    const s = h.chat.createSession()
    const m = await h.chat.send(s.id, h.draft('Draw a red fox', { chatModel: NOVA, mode: 'chat' }))
    await waitingOk(s.id)
    await h.chat.confirm(s.id, m.id, null, true)
    await h.idle(s.id)
    expect(posts()).toHaveLength(1)
    expect(posts()[0].body.tools).toBeUndefined()
    expect(h.fake.calls.some((c) => c.path === '/v1/images/generations')).toBe(false)
  })
})

describe('a hidden or unavailable model is refused, never swapped (1.9.0, round 1: exit 3)', () => {
  const SOL = { provider: 'openai', model: 'gpt-6.2-sol' }
  // On the fake's list with a shutdown date: one of the models 1.8.4 offered
  // with guessed options, no longer offered.
  const GONE = { provider: 'openai', model: 'gpt-4o' }
  const REFUSED = 'gpt-4o is hidden or not available: pick another model.'

  it('the shared check: hidden, gone, or a list not read yet (nothing changes)', async () => {
    const { unusableWhy, unusableNote } = await import('../src/shared/model-choice')
    h = await chatHarness('mm-choice', CAP_OFF)
    const cat = h.registry.catalog()
    expect(unusableWhy(cat, SOL, 'chat')).toBeNull()
    expect(unusableWhy(cat, GONE, 'chat')).toBe('gone')
    expect(unusableWhy(cat, { provider: 'openai', model: 'gpt-4.1' }, 'chat')).toBe('gone')
    h.settings.models.hidden = ['openai:gpt-7-nova']
    expect(unusableWhy(h.registry.catalog(), NOVA, 'chat')).toBe('hidden')
    expect(unusableNote(h.registry.catalog(), NOVA, 'chat')).toBe(
      'gpt-7-nova is hidden: messages with it won’t send until you pick another model.'
    )
    // A provider whose list hasn't been read: nothing is called unavailable.
    const unread = {
      ...cat,
      providers: cat.providers.map((p) => (p.id === 'openai' ? { ...p, fetchedAt: undefined } : p))
    }
    expect(unusableWhy(unread, { provider: 'openai', model: 'gpt-4.1' }, 'chat')).toBeNull()
    // Only the models the request uses: Direct never sends the chat model.
    const s = h.chat.createSession()
    const direct = h.draft('A red fox', {
      mode: 'direct',
      chatModel: GONE,
      imageModel: { provider: 'openai', model: 'gpt-image-2.6-sunburst' }
    })
    expect((await h.chat.estimate(s.id, direct)).confirm?.reason).not.toBe('model-unavailable')
  })

  it('your default, a project default, a chat’s own choice, a preset’s model: refused, nothing sent', async () => {
    h = await chatHarness('mm-refuse-gone', CAP_OFF)
    h.settings.chat.model = GONE
    const project = h.chat.createProject('Uses gpt-4o', { defaults: { chatModel: GONE } })
    const viaDefault = h.chat.createSession()
    const viaProject = h.chat.createSession(project.id)
    const viaChat = h.chat.createSession()
    h.chat.setOverrides(viaChat.id, { chatModel: GONE })
    for (const s of [viaDefault, viaProject, viaChat]) {
      const draft = { ...h.chat.defaults(s.id), mode: 'general' as const, text: 'Hi' }
      // The estimate says it, as a stop.
      expect((await h.chat.estimate(s.id, draft)).confirm).toMatchObject({
        reason: 'model-unavailable',
        blocked: true,
        message: REFUSED
      })
      await expect(h.chat.send(s.id, draft)).rejects.toThrow(REFUSED)
    }
    // A preset's options are put in the draft by the composer: the same.
    const viaPreset = h.chat.createSession()
    await expect(
      h.chat.send(viaPreset.id, h.draft('Hi', { chatModel: GONE, mode: 'general' }))
    ).rejects.toThrow(REFUSED)
    expect(posts()).toHaveLength(0)
    // Nothing was queued, and your choices stay as they were.
    for (const s of [viaDefault, viaProject, viaChat, viaPreset])
      expect(await h.messages(s.id)).toHaveLength(0)
    expect(h.chat.defaults(viaChat.id).chatModel).toEqual(GONE)
  })

  it('every chat model hidden: refused, nothing sent', async () => {
    h = await chatHarness('mm-refuse-all', CAP_OFF)
    h.settings.models.hidden = h.registry
      .catalog()
      .models.filter((m) => m.chat)
      .map((m) => `${m.ref.provider}:${m.ref.model}`)
    const s = h.chat.createSession()
    await expect(h.chat.send(s.id, h.draft('Hi', { mode: 'general' }))).rejects.toThrow(
      /is hidden or not available: pick another model/
    )
    expect(posts()).toHaveLength(0)
  })

  it('a queued message whose model you hid: waits as a stop, nothing sent', async () => {
    h = await chatHarness('mm-refuse-queued', CAP_OFF)
    h.fake.holdSlow()
    h.key.value = 'sk-fake-slow-chattestchat0001'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('First', { chatModel: SOL, mode: 'general' }))
    const terra = { provider: 'openai', model: 'gpt-6.1-terra' }
    const q = await h.chat.send(s.id, h.draft('Second', { chatModel: terra, mode: 'general' }))
    expect(q.status).toBe('queued')
    h.settings.models.hidden = ['openai:gpt-6.1-terra']
    h.fake.releaseSlow()
    await until(
      'the queued message waits as a stop',
      async () => {
        const w = (await h!.chat.waiting(s.id))[0]
        if (w?.confirm.reason !== 'model-unavailable') throw new Error('not yet')
      },
      harnessChanged(h)
    )
    const w = (await h.chat.waiting(s.id))[0]
    expect(w.confirm).toMatchObject({
      blocked: true,
      message: 'GPT-6.1 Terra is hidden or not available: pick another model.'
    })
    // Only the first message went; the queued one never does (its options unchanged).
    expect(posts().map((b) => b.body.model)).toEqual(['gpt-6.2-sol'])
    expect((await h.messages(s.id)).find((m) => m.id === q.id)?.send?.chatModel).toEqual(terra)
    await expect(h.chat.confirm(s.id, q.id, null, true)).rejects.toThrow()
    expect(posts()).toHaveLength(1)
  })

  it('approve with A, hide A: nothing is sent on A’s OK', async () => {
    h = await chatHarness('mm-refuse-ok', CAP_OFF)
    const s = h.chat.createSession()
    const m = await h.chat.send(s.id, h.draft('Say hi', { chatModel: NOVA, mode: 'general' }))
    expect((await waitingOk(s.id)).confirm.reason).toBe('unknown-price')
    h.settings.models.hidden = ['openai:gpt-7-nova']
    await h.chat.confirm(s.id, m.id, null, true)
    await until(
      'it waits as a stop',
      async () => {
        const w = (await h!.chat.waiting(s.id))[0]
        if (w?.confirm.reason !== 'model-unavailable') throw new Error('not yet')
      },
      harnessChanged(h)
    )
    expect(posts()).toHaveLength(0)
    expect(h.gemini.bodies).toHaveLength(0)
  })

  it('Retry with a model you hid since: refused, nothing sent again', async () => {
    h = await chatHarness('mm-refuse-retry', CAP_OFF)
    // Refused before it ran (not charged): Retry would send it again.
    h.key.value = 'sk-fake-overloaded-chattestchat01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hi', { chatModel: SOL, mode: 'general' }))
    const a = reply(await h.idle(s.id))
    expect(a.status).not.toBe('done')
    const before = posts().length
    h.settings.models.hidden = ['openai:gpt-6.2-sol']
    // The reply stays as it was, with why (round 2: refused where money is held).
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.messages(s.id)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true,
      message: 'GPT-6.2 Sol is hidden or not available: pick another model.'
    })
    expect(posts()).toHaveLength(before)
  })

  it('a hidden image model in Direct mode is refused', async () => {
    h = await chatHarness('mm-refuse-image', CAP_OFF)
    h.settings.models.hidden = ['openai:gpt-image-2.6-flare']
    const s = h.chat.createSession()
    await expect(
      h.chat.send(
        s.id,
        h.draft('A red fox', {
          mode: 'direct',
          imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' }
        })
      )
    ).rejects.toThrow(/2\.6 Flare is hidden or not available: pick another model/i)
    expect(h.fake.responses.bodies.filter((b) => b.path === '/v1/images/generations')).toHaveLength(
      0
    )
  })

  it('Regenerate keeps the model it was made with: hidden, it’s refused until you pick one', async () => {
    h = await chatHarness('mm-refuse-regen', CAP_OFF)
    const FLARE = { provider: 'openai', model: 'gpt-image-2.6-flare' }
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('A red fox', { mode: 'direct', imageModel: FLARE }))
    const made = reply(await h.idle(s.id))
    const src = (made.items ?? []).find((i) => i.type === 'image') as { assetId: string }
    const gens = () => h!.fake.responses.bodies.filter((b) => b.path === '/v1/images/generations')
    expect(gens()).toHaveLength(1)
    h.settings.models.hidden = ['openai:gpt-image-2.6-flare']
    const base = h.chat.defaults(s.id)
    const action = { kind: 'regenerate' as const, sourceId: src.assetId }
    expect((await h.chat.estimateAction(s.id, base, action)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true
    })
    await expect(h.chat.runAction(s.id, base, action)).rejects.toThrow(
      /2\.6 Flare is hidden or not available: pick another model/i
    )
    expect(gens()).toHaveLength(1)
    // You pick another in the dialog: that one is used.
    const SUN = { provider: 'openai', model: 'gpt-image-2.6-sunburst' }
    await h.chat.runAction(s.id, base, action, { imageModel: SUN })
    await h.idle(s.id)
    expect(gens().map((b) => (b.body as { model: string }).model)).toEqual([
      'gpt-image-2.6-flare',
      'gpt-image-2.6-sunburst'
    ])
  })

  it('hidden models aren’t offered in the pickers; a chosen one says why', async () => {
    const { pickerGroups } = await import('../src/shared/picker')
    h = await chatHarness('mm-picker', CAP_OFF)
    h.settings.models.hidden = ['openai:gpt-7-nova']
    const cat = h.registry.catalog()
    const r = pickerGroups(cat, 'chat', NOVA, { favorites: [], recent: [] })
    const offered = r.groups.filter((g) => g.id !== 'unavailable').flatMap((g) => g.items)
    expect(offered.some((i) => i.ref.model === 'gpt-7-nova')).toBe(false)
    expect(r.current?.unavailable).toBe('Hidden in Settings: unhide it there, or pick another')
    expect(cat.models.find((m) => m.ref.model === 'gpt-7-nova')?.hidden).toBe(true)
  })
})

describe('round 2: one availability check, where money is held (fixes 1 and 2)', () => {
  const SOL = { provider: 'openai', model: 'gpt-6.2-sol' }
  const TERRA = { provider: 'openai', model: 'gpt-6.1-terra' }
  const FLARE = { provider: 'openai', model: 'gpt-image-2.6-flare' }
  const imagePosts = (): unknown[] =>
    h!.fake.responses.bodies.filter((b) => b.path.startsWith('/v1/images/'))
  const svgImage = (author: string) => ({
    ...h!.draft('').image,
    size: '1024x1024',
    quality: 'low',
    format: 'svg',
    count: 1,
    extras: { moderation: 'auto', svgModel: author }
  })

  /** Runs `fn` once, right after the next estimate is worked out (before anything uses it). */
  function afterNextEstimate(fn: () => void): void {
    const svc = h!.chat as unknown as { estimateNow: (...a: unknown[]) => Promise<unknown> }
    const orig = svc.estimateNow.bind(h!.chat)
    svc.estimateNow = async (...a: unknown[]) => {
      const e = await orig(...a)
      delete (svc as { estimateNow?: unknown }).estimateNow
      fn()
      return e
    }
  }

  async function waitsAsStop(sid: string): Promise<ConfirmNeed> {
    let w: { confirm: ConfirmNeed } | undefined
    await until(
      'it waits as a stop',
      async () => {
        w = (await h!.chat.waiting(sid))[0]
        if (w?.confirm.reason !== 'model-unavailable') throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    return w!.confirm
  }

  it('the queue: a model hidden while its estimate is worked out waits as a stop, never sent without your OK (P1 #1)', async () => {
    h = await chatHarness('mm2-pump-race', CAP_OFF)
    const s = h.chat.createSession()
    // No price set: it would ask first. Hidden while the queue works out its estimate.
    afterNextEstimate(() => {
      h!.settings.models.hidden = ['openai:gpt-7-nova']
    })
    await h.chat.send(s.id, h.draft('Say hi', { chatModel: NOVA, mode: 'general' }))
    expect(await waitsAsStop(s.id)).toMatchObject({
      blocked: true,
      message: 'gpt-7-nova is hidden or not available: pick another model.'
    })
    expect(posts()).toHaveLength(0)
    expect(h.spend.today()).toEqual({ spent: 0, reserved: 0 })
  })

  it('hidden after every other check, right before its hold: refused there, nothing held or sent', async () => {
    h = await chatHarness('mm2-hold-race', CAP_OFF)
    const s = h.chat.createSession()
    // The cap's last look is the queue's final step before the hold.
    const paid = (h.chat as unknown as { paid: { capBlock: (...a: unknown[]) => unknown } }).paid
    const capBlock = paid.capBlock.bind(paid)
    paid.capBlock = (...a: unknown[]) => {
      h!.settings.models.hidden = ['openai:gpt-6.2-sol']
      return capBlock(...a)
    }
    await h.chat.send(s.id, h.draft('Say hi', { chatModel: SOL, mode: 'general' }))
    expect(await waitsAsStop(s.id)).toMatchObject({
      blocked: true,
      message: 'GPT-6.2 Sol is hidden or not available: pick another model.'
    })
    expect(posts()).toHaveLength(0)
    expect(h.spend.today()).toEqual({ spent: 0, reserved: 0 })
  })

  it('Retry: a model hidden while its estimate is worked out is refused, nothing sent again (P1 #1)', async () => {
    h = await chatHarness('mm2-retry-race', CAP_OFF)
    // Refused before it ran (not charged): Retry would send it again without asking.
    h.key.value = 'sk-fake-overloaded-chattestchat01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hi', { chatModel: SOL, mode: 'general' }))
    const a = reply(await h.idle(s.id))
    expect(a.status).not.toBe('done')
    const before = posts().length
    afterNextEstimate(() => {
      h!.settings.models.hidden = ['openai:gpt-6.2-sol']
    })
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.messages(s.id)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true,
      message: 'GPT-6.2 Sol is hidden or not available: pick another model.'
    })
    expect(posts()).toHaveLength(before)
  })

  it('Retry that would ask "may charge again": the stop is the answer, never a price question (fix 2)', async () => {
    h = await chatHarness('mm2-retry-stop', {
      ...CAP_OFF,
      advanced: { resumableChats: false }
    })
    // Cut mid-stream with store: false: it may have been charged, and can't be read back.
    h.key.value = 'sk-fake-drop_mid-chattestchat01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Say hi', { chatModel: SOL, mode: 'general' }))
    const a = reply(await h.idle(s.id))
    expect(a.charged).toBe('maybe')
    h.settings.models.hidden = ['openai:gpt-6.2-sol']
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.messages(s.id)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true
    })
    expect(posts()).toHaveLength(1)
  })

  it('hidden is by id: a key switch cleared the list, the hidden new model stays refused (P2 #2)', async () => {
    const { unusableWhy } = await import('../src/shared/model-choice')
    h = await chatHarness('mm2-hidden-unread', CAP_OFF)
    h.openaiModels.clear()
    h.settings.models.hidden = ['openai:gpt-7-nova']
    expect(unusableWhy(h.registry.catalog(), NOVA, 'chat')).toBe('hidden')
    const s = h.chat.createSession()
    const draft = h.draft('Say hi', { chatModel: NOVA, mode: 'general' })
    expect((await h.chat.estimate(s.id, draft)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true
    })
    await expect(h.chat.send(s.id, draft)).rejects.toThrow(
      'gpt-7-nova is hidden or not available: pick another model.'
    )
    expect(posts()).toHaveLength(0)
  })

  it('a hidden chat model is never sent as the SVG author, in Direct or Chat mode (P2 #3)', async () => {
    h = await chatHarness('mm2-svg-author', CAP_OFF)
    h.settings.models.hidden = ['openai:gpt-6.2-sol']
    const s = h.chat.createSession()
    const refused = 'GPT-6.2 Sol is hidden or not available: pick another model.'
    const direct = h.draft('a bakery logo', {
      mode: 'direct',
      imageModel: FLARE,
      image: svgImage('gpt-6.2-sol')
    })
    expect((await h.chat.estimate(s.id, direct)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true,
      message: refused
    })
    await expect(h.chat.send(s.id, direct)).rejects.toThrow(refused)
    const chat = h.draft('Draw a bakery logo', {
      mode: 'chat',
      chatModel: TERRA,
      imageModel: FLARE,
      image: svgImage('gpt-6.2-sol')
    })
    await expect(h.chat.send(s.id, chat)).rejects.toThrow(refused)
    // OpenAI's own author ("Default") names no chat model: it goes.
    expect(
      (
        await h.chat.estimate(s.id, {
          ...direct,
          image: svgImage('default')
        })
      ).confirm?.reason
    ).not.toBe('model-unavailable')
    expect(imagePosts()).toHaveLength(0)
    expect(posts()).toHaveLength(0)
  })

  it('Direct video with no video model runs as an image request: its hidden image model is refused (P2 #4)', async () => {
    h = await chatHarness('mm2-direct-video-none', CAP_OFF)
    h.settings.models.hidden = ['openai:gpt-image-2.6-flare']
    const s = h.chat.createSession()
    const d = h.draft('A red fox', {
      mode: 'direct',
      directVideo: true,
      videoModel: null,
      imageModel: FLARE
    })
    expect((await h.chat.estimate(s.id, d)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true
    })
    await expect(h.chat.send(s.id, d)).rejects.toThrow(/2\.6 Flare is hidden or not available/i)
    expect(imagePosts()).toHaveLength(0)
  })

  it('a hidden video model: Direct video and a Chat that offers create_video are refused', async () => {
    h = await chatHarness('mm2-video-hidden', CAP_OFF)
    h.settings.models.hidden = ['google:gemini-omni-1.2-flash']
    const s = h.chat.createSession()
    const direct = h.draft('A fox running', {
      mode: 'direct',
      directVideo: true,
      videoModel: GEMINI_VIDEO
    })
    expect((await h.chat.estimate(s.id, direct)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true
    })
    await expect(h.chat.send(s.id, direct)).rejects.toThrow(/is hidden or not available/)
    const chat = h.draft('Make a short clip of a fox', {
      mode: 'chat',
      chatModel: SOL,
      videoModel: GEMINI_VIDEO
    })
    expect((await h.chat.estimate(s.id, chat)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true
    })
    // General mode never offers it: the video model isn't used.
    expect((await h.chat.estimate(s.id, { ...chat, mode: 'general' })).confirm?.reason).not.toBe(
      'model-unavailable'
    )
    expect(h.gemini.bodies).toHaveLength(0)
  })

  it('a 1.8.4 journal’s id for a store: false reply is never used: not after a restart, not by Retry (fix 7)', async () => {
    h = await chatHarness('mm2-old-journal', { ...CAP_OFF, advanced: { resumableChats: false } })
    // Its reply streams for a while: the app closes while it's under way.
    h.key.value = 'sk-fake-slow_stream-chattestchat1'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Say hi', { chatModel: SOL, mode: 'general' }))
    await until(
      'it was sent',
      async () => {
        if (!posts().length) throw new Error('not yet')
      },
      harnessChanged(h)
    )
    const asst = reply(await h.messages(s.id))
    const job = h.jobs.forMessage(asst.id).find((j) => j.op === 'chat')!
    // 1.9.0 writes no id for a store: false reply; 1.8.4 wrote one, marked stored: false.
    expect(job.handle).toBeUndefined()
    const jobsPath = h.jobs.path
    const msgPath = messagesPath(h.dataDir, s.id)
    const jobsAt = await readFile(jobsPath, 'utf8')
    const msgsAt = await readFile(msgPath, 'utf8')
    const old: JobRecord = {
      ...job,
      state: 'running',
      handle: {
        provider: 'openai',
        op: 'chat',
        id: 'resp_from184',
        cursor: '3',
        data: { stored: false }
      }
    }
    // The app closed mid-reply with that journal (as 1.8.4 left it).
    await h.restart({
      kill: true,
      before: async () => {
        await writeFile(jobsPath, jobsAt + JSON.stringify({ t: 'job', j: old }) + '\n')
        await writeFile(msgPath, msgsAt)
      }
    })
    await h.chat.recover()
    await h.idle(s.id)
    const reads = () =>
      h!.fake.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/v1/responses/'))
    // Never read back by that id, and the journal no longer holds it.
    expect(reads()).toHaveLength(0)
    expect(h.jobs.get(job.id)?.handle).toBeUndefined()
    expect(await readFile(jobsPath, 'utf8')).not.toContain('resp_from184')
    const cut = reply(await h.messages(s.id))
    expect(cut.status).not.toBe('done')
    // Retry sends it again only with your OK (it may have been charged); nothing is read back.
    await h.chat.retry(s.id, cut.id)
    expect(reply(await h.messages(s.id)).confirm?.reason).toBe('may-charge-again')
    expect(reads()).toHaveLength(0)
    expect(posts()).toHaveLength(1)
  })
})

describe('round 3: what the request really uses, and Retry asking again', () => {
  const SOL = { provider: 'openai', model: 'gpt-6.2-sol' }
  const FLARE = { provider: 'openai', model: 'gpt-image-2.6-flare' }
  const SUN26 = { provider: 'openai', model: 'gpt-image-2.6-sunburst' }
  const gens = () =>
    h!.fake.calls.filter((c) => c.method === 'POST' && c.path === '/v1/images/generations')
  const svgImage = (author: string) => ({
    ...h!.draft('').image,
    size: '1024x1024',
    quality: 'low',
    format: 'svg',
    count: 1,
    extras: { moderation: 'auto', svgModel: author }
  })

  it('a saved SVG author that’s no longer offered is refused, never turned into Default: Send and Retry (P2 #1)', async () => {
    h = await chatHarness('mm3-svg-gone', CAP_OFF)
    // Refused before it ran (not charged): Retry would send it again without asking.
    h.key.value = 'sk-fake-overloaded-chattestchat01'
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('a bakery logo', {
        mode: 'direct',
        imageModel: FLARE,
        image: svgImage('gpt-6.2-sol')
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    const before = gens().length
    // Saved by 1.8.4 with an author 1.9.0 doesn't offer (a new chat model is
    // never an SVG author): the app closes, and opens with that message.
    const msgPath = messagesPath(h.dataDir, s.id)
    await h.restart({
      before: async () => {
        const text = await readFile(msgPath, 'utf8')
        expect(text).toContain('"svgModel":"gpt-6.2-sol"')
        await writeFile(
          msgPath,
          text.replaceAll('"svgModel":"gpt-6.2-sol"', '"svgModel":"gpt-7-nova"')
        )
      }
    })
    const refused = 'gpt-7-nova is hidden or not available: pick another model.'
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.messages(s.id)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true,
      message: refused
    })
    // Send and the estimate say the same.
    const draft = h.draft('a bakery logo', {
      mode: 'direct',
      imageModel: FLARE,
      image: svgImage('gpt-7-nova')
    })
    expect((await h.chat.estimate(s.id, draft)).confirm?.message).toBe(refused)
    await expect(h.chat.send(s.id, draft)).rejects.toThrow(refused)
    expect(gens()).toHaveLength(before)
    // An SVG author that's offered, and "Default", still go.
    for (const author of ['gpt-6.2-sol', 'default'])
      expect(
        (await h.chat.estimate(s.id, { ...draft, image: svgImage(author) })).confirm?.reason
      ).not.toBe('model-unavailable')
  })

  it('the 2.6 → 2.5 stand-in the provider will use: hidden, it’s refused before anything is held (P2 #2)', async () => {
    h = await chatHarness('mm3-standin', CAP_OFF)
    h.settings.models.hidden = ['openai:gpt-image-2.5-sunburst']
    const s = h.chat.createSession()
    const draft = h.draft('Draw a red fox', { mode: 'chat', chatModel: SOL, imageModel: SUN26 })
    // Nothing remembered: 2.6 itself goes in the image tool, so the hidden 2.5 isn't used.
    expect((await h.chat.estimate(s.id, draft)).confirm?.reason).not.toBe('model-unavailable')
    // 2.6 was refused in the chat's image tool lately: 2.5 Sunburst stands in…
    h.fallback.record('gpt-image-2.6-sunburst', 'rejected')
    const refused = /GPT.Image 2\.5 Sunburst is hidden or not available: pick another model/i
    expect((await h.chat.estimate(s.id, draft)).confirm).toMatchObject({
      reason: 'model-unavailable',
      blocked: true
    })
    await expect(h.chat.send(s.id, draft)).rejects.toThrow(refused)
    expect(posts()).toHaveLength(0)
  })

  it('a stand-in hidden as the queue sends it: refused before its hold, nothing held or sent (P2 #2)', async () => {
    h = await chatHarness('mm3-standin-hold', CAP_OFF)
    h.fallback.record('gpt-image-2.6-sunburst', 'rejected')
    const held: string[] = []
    const reserve = h.spend.reserve.bind(h.spend)
    h.spend.reserve = (key: string, ...rest: unknown[]) => {
      held.push(key)
      return (reserve as (...a: unknown[]) => void)(key, ...rest)
    }
    // The cap's last look is the queue's final step before the hold.
    const paid = (h.chat as unknown as { paid: { capBlock: (...a: unknown[]) => unknown } }).paid
    const capBlock = paid.capBlock.bind(paid)
    paid.capBlock = (...a: unknown[]) => {
      h!.settings.models.hidden = ['openai:gpt-image-2.5-sunburst']
      return capBlock(...a)
    }
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Draw a red fox', { mode: 'chat', chatModel: SOL, imageModel: SUN26 })
    )
    let w: ConfirmNeed | undefined
    await until(
      'it waits as a stop',
      async () => {
        w = (await h!.chat.waiting(s.id))[0]?.confirm
        if (w?.reason !== 'model-unavailable') throw new Error('not yet')
      },
      harnessChanged(h)
    )
    expect(w?.message).toMatch(/GPT.Image 2\.5 Sunburst is hidden or not available/i)
    expect(held).toEqual([])
    expect(posts()).toHaveLength(0)
  })

  /** A reply cut mid-stream with store: false: it may have been charged, and Retry asks first. */
  async function maybeCharged(name: string): Promise<{ sid: string; id: string }> {
    h = await chatHarness(name, { ...CAP_OFF, advanced: { resumableChats: false } })
    h.key.value = 'sk-fake-drop_mid-chattestchat01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Say hi', { chatModel: SOL, mode: 'general' }))
    const a = reply(await h.idle(s.id))
    expect(a.charged).toBe('maybe')
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.messages(s.id)).confirm?.reason).toBe('may-charge-again')
    return { sid: s.id, id: a.id }
  }
  const retryCard = async (sid: string) => reply(await h!.messages(sid)).confirm

  it('Retry OK’d, then stopped by an unavailable model: once it’s back, Retry asks again (P1)', async () => {
    const { sid, id } = await maybeCharged('mm3-retry-model')
    h!.settings.models.hidden = ['openai:gpt-6.2-sol']
    await h!.chat.confirmRetry(sid, id, true)
    expect(await retryCard(sid)).toMatchObject({ reason: 'model-unavailable', blocked: true })
    h!.settings.models.hidden = []
    await h!.chat.retry(sid, id)
    expect((await retryCard(sid))?.reason).toBe('may-charge-again')
    expect(posts()).toHaveLength(1)
  })

  it('Retry OK’d, then stopped by the daily cap: once it’s lifted, Retry asks again (P1)', async () => {
    const { sid, id } = await maybeCharged('mm3-retry-cap')
    h!.settings.spending.dailyCap = { enabled: true, usd: 0.000001 }
    await h!.chat.confirmRetry(sid, id, true)
    expect(await retryCard(sid)).toMatchObject({ reason: 'daily-cap', blocked: true })
    h!.settings.spending.dailyCap = { enabled: false, usd: 5 }
    await h!.chat.retry(sid, id)
    expect((await retryCard(sid))?.reason).toBe('may-charge-again')
    expect(posts()).toHaveLength(1)
  })

  it('Retry OK’d while another reply is under way (so it doesn’t start): the next Retry asks again (round 4)', async () => {
    const { sid, id } = await maybeCharged('mm4-retry-busy')
    // Another reply is under way in this chat (it streams for a while).
    h!.key.value = 'sk-fake-slow_stream-chattestchat1'
    await h!.chat.send(sid, h!.draft('Tell me about kites', { chatModel: SOL, mode: 'general' }))
    await until(
      'the other reply is under way',
      async () => {
        if (posts().length < 2) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    // Your OK, but this Retry can't start now: it throws.
    await expect(h!.chat.confirmRetry(sid, id, true)).rejects.toThrow(
      /Wait for the reply under way/
    )
    await h!.idle(sid)
    const sent = posts().length
    // The OK was for that attempt only: the next Retry asks again.
    await h!.chat.retry(sid, id)
    const cut = (await h!.messages(sid)).find((m) => m.id === id)!
    expect(cut.confirm?.reason).toBe('may-charge-again')
    expect(posts()).toHaveLength(sent)
  })

  it('Retry OK’d, then asked again for a new reason and cancelled: the next Retry asks from the start (P1)', async () => {
    const { sid, id } = await maybeCharged('mm3-retry-cancel')
    // Your OK covers "may charge again"; a new reason (over your per-request limit) asks again.
    h!.settings.spending.askAboveUsd = 0
    await h!.chat.confirmRetry(sid, id, true)
    const again = await retryCard(sid)
    expect(again?.items).toEqual(expect.arrayContaining(['over-limit', 'may-charge-again']))
    // You cancel it, and the limit goes back up.
    await h!.chat.confirmRetry(sid, id, false)
    h!.settings.spending.askAboveUsd = 100
    await h!.chat.retry(sid, id)
    expect((await retryCard(sid))?.reason).toBe('may-charge-again')
    expect(posts()).toHaveLength(1)
  })
})
