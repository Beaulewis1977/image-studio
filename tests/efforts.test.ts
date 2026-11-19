// Reasoning effort: each OpenAI chat model offers the efforts its own docs page
// lists (with the default), the request carries the chosen one, a refusal
// (HTTP 400 on reasoning.effort) is never retried by itself and is remembered
// for the model for a week (the nearest allowed value is used instead), and
// the Chat-mode image tool carries `complexity` only for an image model that
// has it. Fake servers only (never a real API).

import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { coerceEffort, effortLabel, nearestEffort } from '../src/shared/options'
import {
  CHAT_FAMILIES,
  chatCapabilities,
  EFFORTS_CHECKED
} from '../src/main/providers/openai/capabilities'
import { EffortMemory, isEffortRefusal } from '../src/main/providers/openai/effort-memory'
import { imageToolConfig } from '../src/main/providers/openai/responses'
import { RECHECK_MS } from '../src/main/providers/openai/tool-fallback'
import { chatHarness, OPENAI_CHAT, OPENAI_IMAGE, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const bodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const effortOf = (b: Record<string, unknown>): unknown =>
  (b.reasoning as { effort?: unknown } | undefined)?.effort
const toolOf = (b: Record<string, unknown>) =>
  (b.tools as { type: string; complexity?: unknown; model?: unknown }[]).find(
    (t) => t.type === 'image_generation'
  )

describe('each chat model offers what its docs page lists', () => {
  it('matches the model pages (checked on the date it says)', () => {
    expect(EFFORTS_CHECKED).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    const caps = (id: string) => chatCapabilities(id)!
    // "none, low, medium (default), high, xhigh, and max"
    for (const id of ['gpt-6-luna', 'gpt-6-sol', 'gpt-6.1-terra', 'gpt-5.6-sol'])
      expect(caps(id)).toMatchObject({
        efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'medium'
      })
    // GPT-6.1 Sol: "low, medium (default), high, xhigh, and max".
    expect(caps('gpt-6.1-sol')).toMatchObject({
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'medium'
    })
    // GPT-5.4: "none (default), low, medium, high and xhigh".
    expect(caps('gpt-5.4')).toMatchObject({
      efforts: ['none', 'low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'none'
    })
    // GPT-5.5 Pro: "medium, high (default) and xhigh"; GPT-5 Pro: high only.
    expect(caps('gpt-5.5-pro')).toMatchObject({
      efforts: ['medium', 'high', 'xhigh'],
      defaultEffort: 'high'
    })
    expect(caps('gpt-5-pro').efforts).toEqual(['high'])
    // GPT-6.2: only `none` is documented as rejected, so they're marked unconfirmed.
    for (const id of ['gpt-6.2-sol', 'gpt-6.2-astra']) {
      expect(caps(id).efforts).not.toContain('none')
      expect(caps(id)).toMatchObject({ effortsUnconfirmed: true, defaultUnconfirmed: true })
    }
    // Every model names its source page.
    for (const f of CHAT_FAMILIES)
      expect(f.effortsSource).toBe(`https://developers.openai.com/api/docs/models/${f.family}`)
    // Unconfirmed only where the docs don't list the values.
    expect(CHAT_FAMILIES.filter((f) => f.effortsUnconfirmed).map((f) => f.family)).toEqual([
      'gpt-6.2-sol',
      'gpt-6.2-astra',
      'gpt-5-mini'
    ])
  })

  it('labels and the nearest allowed value', () => {
    expect(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].map(effortLabel)).toEqual([
      'None (instant)',
      'Minimal',
      'Low',
      'Medium',
      'High',
      'Extra high',
      'Max'
    ])
    expect(nearestEffort('xhigh', ['low', 'medium', 'high'])).toBe('high')
    expect(nearestEffort('none', ['low', 'medium', 'high', 'xhigh', 'max'])).toBe('low')
    // A tie goes to the lower one (it costs less).
    expect(nearestEffort('medium', ['low', 'high'])).toBe('low')
    expect(nearestEffort('high', [])).toBeNull()
  })

  it('a 400 is an effort refusal only when it’s about reasoning.effort', () => {
    const base = { kind: 'bad_request', status: 400, message: 'Unsupported value' }
    expect(isEffortRefusal({ ...base, param: 'reasoning.effort' }, 'xhigh')).toBe(true)
    expect(isEffortRefusal({ ...base, param: 'tools[0].model' }, 'xhigh')).toBe(false)
    expect(isEffortRefusal({ ...base, param: 'reasoning.effort' }, undefined)).toBe(false)
    expect(isEffortRefusal({ kind: 'rate_limit', status: 429, message: '' }, 'high')).toBe(false)
  })
})

describe('the request carries the chosen effort', () => {
  it('sends reasoning.effort as chosen, and nothing for the model’s default', async () => {
    h = await chatHarness('effort-body')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hello there', { reasoningEffort: 'xhigh' }))
    await h.idle(s.id)
    await h.chat.send(s.id, h.draft('And again', { reasoningEffort: 'default' }))
    await h.idle(s.id)
    const [first, second] = bodies(h)
    expect(effortOf(first)).toBe('xhigh')
    expect(second.reasoning).toBeUndefined()
  })
})

describe('a refused effort', () => {
  it('isn’t retried by itself, says so, moves the chat to the nearest allowed value, and is remembered', async () => {
    h = await chatHarness('effort-refused')
    h.key.value = 'sk-fake-effort_refuse-effortefforteffort1'
    const s = h.chat.createSession()
    h.chat.setOverrides(s.id, { chatModel: OPENAI_CHAT, reasoningEffort: 'xhigh' })
    await h.chat.send(s.id, h.draft('Hello there', { reasoningEffort: 'xhigh' }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error).toMatchObject({
      title: 'Reasoning effort not accepted',
      effortRefused: { model: 'gpt-6.2-sol', effort: 'xhigh', next: 'high' }
    })
    expect(a.error?.message).toMatch(/“Extra high”.*nothing was charged.*“High”/)
    expect(a.charged).toBe('no')
    // Sent once: never again by itself.
    expect(bodies(h)).toHaveLength(1)
    // The Chat picker no longer offers it for this model, and says why.
    const sol = h.openai.models().find((m) => m.ref.model === 'gpt-6.2-sol')!
    expect(sol.chat?.efforts?.values).not.toContain('xhigh')
    expect(sol.chat?.efforts?.refused?.map((r) => r.value)).toEqual(['xhigh'])
    // This chat's choice moved to the nearest allowed one; Settings shows it.
    expect(h.db.sessions.get(s.id)?.overrides?.reasoningEffort).toBe('high')
    expect(h.openai.effortStatus()).toMatchObject([{ model: 'gpt-6.2-sol', effort: 'xhigh' }])
    // Sending again (even with the old choice) uses the nearest allowed value.
    await h.chat.send(s.id, h.draft('Hello again', { reasoningEffort: 'xhigh' }))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    expect(effortOf(bodies(h)[1])).toBe('high')
    // Remembered across a restart.
    await h.restart()
    expect(h.openai.effortStatus()).toHaveLength(1)
  })

  it('is offered again after a week, and forgotten once it works', async () => {
    const dir = await makeTemp('effort-memory')
    try {
      let now = Date.UTC(2026, 10, 18)
      const mem = new EffortMemory(join(dir, 'openai-efforts.json'), [dir], () => now)
      await mem.load()
      mem.record('gpt-6.2-sol-2026-11-01', 'max')
      expect(mem.refused('gpt-6.2-sol').map((r) => r.value)).toEqual(['max'])
      now += RECHECK_MS
      expect(mem.refused('gpt-6.2-sol')).toEqual([])
      mem.accepted('gpt-6.2-sol', 'max')
      expect(mem.status()).toEqual([])
      await mem.flush()
    } finally {
      await removeTemp(dir)
    }
  })

  it('a refused effort coerces to the nearest one left', () => {
    const caps = { streaming: true, functionTools: true, imageInput: true }
    const efforts = { values: ['low', 'medium', 'high'], default: 'medium' }
    expect(coerceEffort('xhigh', { ...caps, efforts }).value).toBe('high')
  })
})

describe('complexity in the Chat-mode image tool', () => {
  const opts = {
    size: '1024x1024',
    quality: 'medium',
    count: 1,
    format: 'png',
    background: 'auto',
    partialImages: 0,
    extras: { complexity: 'low' }
  } as never

  it('is sent for an image model that has it (2.6), never for one that doesn’t (2.5)', () => {
    expect(imageToolConfig('gpt-image-2.6-sunburst', opts).complexity).toBe('low')
    expect(imageToolConfig('gpt-image-2.5-sunburst', opts).complexity).toBeUndefined()
    expect(imageToolConfig('gpt-image-2', opts).complexity).toBeUndefined()
  })

  it('a turn with 2.6 sends it', async () => {
    h = await chatHarness('effort-complexity')
    const s = h.chat.createSession()
    const image = { ...h.draft('').image, extras: { moderation: 'auto', complexity: 'low' } }
    await h.chat.send(s.id, h.draft('Draw a kite', { imageModel: OPENAI_IMAGE, image }))
    await h.idle(s.id)
    expect(toolOf(bodies(h)[0])).toMatchObject({
      model: 'gpt-image-2.6-sunburst',
      complexity: 'low'
    })
  })

  it('when 2.6 falls back to 2.5 in the tool, it’s dropped', async () => {
    h = await chatHarness('effort-complexity-fallback')
    h.key.value = 'sk-fake-tool_refuse-complexitycomplex1'
    const s = h.chat.createSession()
    const image = { ...h.draft('').image, extras: { moderation: 'auto', complexity: 'low' } }
    await h.chat.send(s.id, h.draft('Draw a boat', { imageModel: OPENAI_IMAGE, image }))
    await h.idle(s.id)
    const [refused, retried] = bodies(h).map(toolOf)
    expect(refused).toMatchObject({ model: 'gpt-image-2.6-sunburst', complexity: 'low' })
    expect(retried!.model).toBe('gpt-image-2.5-sunburst')
    expect(retried!.complexity).toBeUndefined()
  })
})
