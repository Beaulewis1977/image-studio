// General chat mode (Phase 11): a text chat with any chat model, with no tool
// at all (no image or video tool, no built-in image tool, no convert_media),
// through the usual gate. Against the fake servers only.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import { layerOptions } from '../src/shared/chat'
import { loadSettings } from '../src/shared/settings-schema'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { ToolRegistry } from '../src/main/tools/registry'
import type { TurnInfo } from '../src/main/tools/types'
import {
  chatHarness,
  FAKECO_CHAT,
  FAKECO_IMAGE,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  type ChatHarness
} from './chat-harness'
import { fakeTool } from './fake-tool'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
})

type Json = Record<string, unknown>
const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const posts = (x: ChatHarness): Json[] =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)

describe('General mode', () => {
  it('OpenAI: no tools at all, even when asked for an image; the estimate has no image', async () => {
    h = await chatHarness('general-openai', {}, { tools: [fakeTool().tool] })
    const s = h.chat.createSession()
    const draft = h.draft('Create an image of a lighthouse', { mode: 'general' })
    const est = await h.chat.estimate(s.id, draft)
    expect(est.includesImage).toBeUndefined()
    expect(est.models).toBe('General: GPT-6.2 Sol')
    await h.chat.send(s.id, draft)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.items ?? []).toEqual([])
    expect(a.notices ?? []).toEqual([])
    const bodies = posts(h)
    expect(bodies).toHaveLength(1)
    expect((bodies[0].tools as unknown[] | undefined) ?? []).toEqual([])
    expect(JSON.stringify(bodies[0])).toMatch(/General mode/)
    expect(h.fake.responses.bodies.some((b) => b.path.startsWith('/v1/images'))).toBe(false)
    expect(a.cost?.lines.every((l) => l.model.provider === 'openai')).toBe(true)
  })

  it('Gemini: no tools sent, with an image and a video model chosen', async () => {
    h = await chatHarness('general-gemini')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Make a picture of a cat', {
        mode: 'general',
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        videoModel: GEMINI_VIDEO
      })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(h.gemini.bodies).toHaveLength(1)
    expect(h.gemini.bodies[0].tools).toBeUndefined()
    expect(a.items ?? []).toEqual([])
  })

  it('a model that can’t call tools gets no "can’t make images" notice', async () => {
    h = await chatHarness('general-fakeco')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('hello', { mode: 'general', chatModel: FAKECO_CHAT, imageModel: FAKECO_IMAGE })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices ?? []).toEqual([])
  })

  it('from the phone: General goes the same way (no tools), through the same gate', async () => {
    h = await chatHarness('general-phone', {}, { tools: [fakeTool().tool] })
    const s = h.chat.createSession()
    const m = await h.chat.send(s.id, h.draft('Draw a cat', { mode: 'general' }), 'phone')
    expect(m.origin).toBe('phone')
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect((posts(h)[0].tools as unknown[] | undefined) ?? []).toEqual([])
  })

  it('a painted mask needs Chat or Direct mode', async () => {
    h = await chatHarness('general-mask')
    const s = h.chat.createSession()
    await expect(
      h.chat.send(
        s.id,
        h.draft('change it', {
          mode: 'general',
          attachments: [{ assetId: 'a', role: 'edit', maskId: 'm' }]
        })
      )
    ).rejects.toThrow(/Chat or Direct mode/)
  })

  it('the registry offers in General only tools marked for it (none of the app’s)', () => {
    const plain = fakeTool().tool
    const marked = { ...fakeTool().tool, name: 'general_tool', general: true }
    const reg = new ToolRegistry([plain, marked])
    const turn = (mode: 'chat' | 'general'): TurnInfo =>
      ({
        send: { mode },
        chatInfo: { chat: { functionTools: true } },
        imagePath: 'none',
        capTool: false
      }) as unknown as TurnInfo
    expect(reg.offered(turn('general')).map((t) => t.name)).toEqual(['general_tool'])
    expect(reg.offered(turn('chat')).map((t) => t.name)).toEqual([plain.name, 'general_tool'])
  })

  it('settings and project defaults take General', () => {
    const s = loadSettings({
      ...DEFAULT_SETTINGS,
      generation: { ...DEFAULT_SETTINGS.generation, mode: 'general' }
    })
    expect(s.generation.mode).toBe('general')
    const base = { ...DEFAULT_SETTINGS.generation, mode: 'chat' as const }
    const opts = layerOptions(
      {
        mode: base.mode,
        chatModel: DEFAULT_SETTINGS.chat.model,
        imageModel: base.imageModel,
        videoModel: null,
        image: {
          size: base.size,
          quality: base.quality,
          count: base.count,
          format: base.format,
          background: base.background,
          partialImages: base.partialImages,
          extras: {}
        },
        reasoningEffort: 'default',
        stream: true
      },
      { mode: 'general' }
    )
    expect(opts.mode).toBe('general')
  })
})
