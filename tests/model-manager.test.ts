// The Model manager (1.9.0): your prices for new chat models (settings,
// price tables, bounds). The send path, hiding and fallback have their own
// tests below in this file as they're built. Fake servers only.

import { afterEach, describe, expect, it } from 'vitest'
import { applySettingsPatch, loadSettings } from '../src/shared/settings-schema'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { costOf } from '../src/shared/pricing'
import { newModelInfo, NEW_MODEL_DEFAULTS } from '../src/shared/new-models'
import { boundChat as boundOpenAI } from '../src/main/providers/openai/prices'
import { boundChat as boundGemini } from '../src/main/providers/gemini/prices'
import type { ConfirmNeed, Message } from '../src/shared/chat'
import { IMAGE_NOT_SENT } from '../src/main/providers/context-images'
import { chatHarness, type ChatHarness } from './chat-harness'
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

  it('a cut stream is never picked up again, after a restart either', async () => {
    h = await chatHarness('mm-unknown-cut', CAP_OFF)
    h.key.value = 'sk-fake-drop_mid-chattestchat01'
    const s = h.chat.createSession()
    const m = await h.chat.send(s.id, h.draft('Say hi', { chatModel: NOVA, mode: 'general' }))
    await waitingOk(s.id)
    await h.chat.confirm(s.id, m.id, null, true)
    const a = reply(await h.idle(s.id))
    expect(a.status).not.toBe('done')
    await h.restart()
    await h.idle(s.id)
    expect(posts()).toHaveLength(1)
    expect(
      h.fake.calls.some((c) => c.method === 'GET' && c.path.startsWith('/v1/responses/'))
    ).toBe(false)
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

describe('hidden and no-longer-offered models fall back (1.9.0)', () => {
  const SOL = { provider: 'openai', model: 'gpt-6.2-sol' }
  // On the fake's list with a shutdown date: one of the models 1.8.4 offered
  // with guessed options, no longer offered.
  const GONE = { provider: 'openai', model: 'gpt-4o' }
  const NOTE = 'gpt-4o is hidden or no longer offered, so GPT-6.2 Sol was used.'

  /** The session's waiting message whose card says `text`. */
  async function waitingWith(sid: string, text: string) {
    let w: { id: string; confirm: ConfirmNeed } | undefined
    await until(
      `a message waits with “${text}”`,
      async () => {
        w = (await h!.chat.waiting(sid)).find((x) => x.confirm.message.includes(text))
        if (!w) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
    return w!
  }

  it('the shared check: hidden, gone, or a list not read yet (nothing changes)', async () => {
    const { swapFor, unusableWhy } = await import('../src/shared/model-choice')
    h = await chatHarness('mm-choice', CAP_OFF)
    const cat = h.registry.catalog()
    expect(unusableWhy(cat, SOL, 'chat')).toBeNull()
    expect(unusableWhy(cat, GONE, 'chat')).toBe('gone')
    expect(unusableWhy(cat, { provider: 'openai', model: 'gpt-4.1' }, 'chat')).toBe('gone')
    h.settings.models.hidden = ['openai:gpt-7-nova']
    expect(unusableWhy(h.registry.catalog(), NOVA, 'chat')).toBe('hidden')
    // A provider whose list hasn't been read: nothing is called gone.
    const unread = {
      ...cat,
      providers: cat.providers.map((p) => (p.id === 'openai' ? { ...p, fetchedAt: undefined } : p))
    }
    expect(unusableWhy(unread, { provider: 'openai', model: 'gpt-4.1' }, 'chat')).toBeNull()
    expect(swapFor(cat, GONE, 'chat', [SOL])?.to).toEqual(SOL)
  })

  it("your default, a project default, a chat's own choice and a preset's model: the same fallback and note", async () => {
    h = await chatHarness('mm-swap-gone', CAP_OFF)
    h.settings.chat.model = GONE
    const project = h.chat.createProject('Uses gpt-4o', { defaults: { chatModel: GONE } })
    const viaDefault = h.chat.createSession()
    const viaProject = h.chat.createSession(project.id)
    const viaChat = h.chat.createSession()
    h.chat.setOverrides(viaChat.id, { chatModel: GONE })
    const viaPreset = h.chat.createSession()
    for (const s of [viaDefault, viaProject, viaChat])
      await h.chat.send(s.id, { ...h.chat.defaults(s.id), mode: 'general', text: 'Hi' })
    // A preset's options are put in the draft by the composer.
    await h.chat.send(viaPreset.id, h.draft('Hi', { chatModel: GONE, mode: 'general' }))
    for (const s of [viaDefault, viaProject, viaChat, viaPreset]) {
      const ms = await h.idle(s.id)
      const a = reply(ms)
      expect(a.status).toBe('done')
      expect(a.notices).toContain(NOTE)
      // The message records the model it was sent with.
      expect(ms.find((m) => m.role === 'user')?.send?.chatModel).toEqual(SOL)
    }
    expect(posts().every((b) => b.body.model === 'gpt-6.2-sol')).toBe(true)
    // Your choice stays where you made it.
    expect(h.settings.chat.model).toEqual(GONE)
    expect(h.chat.defaults(viaChat.id).chatModel).toEqual(GONE)
  })

  it('a queued message whose model you hid goes with the fallback, and says so', async () => {
    h = await chatHarness('mm-swap-queued', CAP_OFF)
    h.fake.holdSlow()
    h.key.value = 'sk-fake-slow-chattestchat0001'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('First', { chatModel: SOL, mode: 'general' }))
    const q = await h.chat.send(
      s.id,
      h.draft('Second', {
        chatModel: { provider: 'openai', model: 'gpt-6.1-terra' },
        mode: 'general'
      })
    )
    expect(q.status).toBe('queued')
    h.settings.models.hidden = ['openai:gpt-6.1-terra']
    h.fake.releaseSlow()
    const ms = await h.idle(s.id)
    const a = reply(ms)
    expect(a.notices).toContain(
      'GPT-6.1 Terra is hidden or no longer offered, so GPT-6.2 Sol was used.'
    )
    expect(posts().map((b) => b.body.model)).toEqual(['gpt-6.2-sol', 'gpt-6.2-sol'])
  })

  it('never on an earlier OK: approve with A, hide A, it asks again for B, nothing sent on A’s OK', async () => {
    h = await chatHarness('mm-swap-ok', CAP_OFF)
    // B, the fallback: your default, a new Gemini model whose price isn't set
    // either (so an OK for A's unknown price would cover it, if it were reused).
    h.settings.chat.model = G5
    const s = h.chat.createSession()
    const m = await h.chat.send(s.id, h.draft('Say hi', { chatModel: NOVA, mode: 'general' }))
    expect((await waitingOk(s.id)).confirm.reason).toBe('unknown-price')
    h.settings.models.hidden = ['openai:gpt-7-nova']
    await h.chat.confirm(s.id, m.id, null, true)
    const again = await waitingWith(s.id, 'gpt-7-nova is hidden or no longer offered')
    expect(again.confirm.reason).toBe('unknown-price')
    expect(again.confirm.message).toMatch(/so gemini-5-flash was used\. Price not set/)
    // Nothing was sent, to A or B.
    expect(posts()).toHaveLength(0)
    expect(h.gemini.bodies).toHaveLength(0)
    await h.chat.confirm(s.id, m.id, null, true)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices).toContain(
      'gpt-7-nova is hidden or no longer offered, so gemini-5-flash was used.'
    )
    expect(posts()).toHaveLength(0)
    expect(h.gemini.bodies.map((b) => b.model)).toEqual(['gemini-5-flash'])
  })

  it('a hidden image model in Direct mode falls back to your default image model', async () => {
    h = await chatHarness('mm-swap-image', CAP_OFF)
    h.settings.models.hidden = ['openai:gpt-image-2.6-flare']
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('A red fox', {
        mode: 'direct',
        imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' }
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices?.join(' ')).toMatch(/GPT.Image 2\.6 Flare is hidden or no longer offered/i)
    const gens = h.fake.responses.bodies.filter((b) => b.path === '/v1/images/generations')
    expect(gens.map((b) => (b.body as { model: string }).model)).toEqual(['gpt-image-2.6-sunburst'])
  })

  it("hidden models aren't offered in the pickers; a chosen one says why", async () => {
    const { pickerGroups } = await import('../src/shared/picker')
    h = await chatHarness('mm-picker', CAP_OFF)
    h.settings.models.hidden = ['openai:gpt-7-nova']
    const cat = h.registry.catalog()
    const r = pickerGroups(cat, 'chat', NOVA, { favorites: [], recent: [] })
    const offered = r.groups.filter((g) => g.id !== 'unavailable').flatMap((g) => g.items)
    expect(offered.some((i) => i.ref.model === 'gpt-7-nova')).toBe(false)
    expect(r.current?.unavailable).toBe('Hidden in Settings: unhide it there, or pick another')
    // Still in the catalog (its label for old messages, and Unhide).
    expect(cat.models.find((m) => m.ref.model === 'gpt-7-nova')?.hidden).toBe(true)
  })
})
