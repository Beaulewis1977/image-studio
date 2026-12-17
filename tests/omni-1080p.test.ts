// Gemini Omni at 1080p (1.10.1, approved 2026-12-16): upscaled by Google,
// inline in the same streamed `store: false` request, and offered up to
// 12 s (the real-data check timed a 3 s clip; longer lengths are estimated
// from it). Every clip's length goes
// through one function before the estimate, whatever its source (Direct,
// the phone, the chat's create_video), so a longer one is never estimated,
// OK'd or sent. Fake servers and temp folders only: no real API is called,
// nothing is charged.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
import { costOf } from '../src/shared/pricing'
import { OMNI_VIDEO_FALLBACK } from '../src/shared/video-options'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { modelInfo } from '../src/main/providers/gemini/capabilities'
import { boundVideo, estimateVideo, geminiPrices } from '../src/main/providers/gemini/prices'
import { ProviderError } from '../src/main/providers/types'
import { runVideo } from '../src/main/providers/gemini/video'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { FAKE_GEMINI_KEY, startFakeGemini, type FakeGemini } from '../tools/fake-gemini/server'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, until } from './until'

const OMNI = 'gemini-omni-1.2-flash'
const LABEL = '1080p (upscaled by Google)'

let server: FakeGemini | undefined
let h: ChatHarness | undefined
afterEach(async () => {
  await server?.close()
  server = undefined
  h?.gemini.releaseVideo()
  await h?.close()
  h = undefined
})

function client(base: string): GeminiClient {
  return new GeminiClient({
    base,
    fetcher: createFetcher(),
    streamFetcher: createStreamFetcher(),
    getKey: async () => FAKE_GEMINI_KEY
  })
}

const request = (duration: number) => ({
  model: OMNI,
  prompt: 'a paper boat on a pond',
  options: { duration, resolution: '1080p', aspectRatio: '16:9', extras: {} },
  inputs: []
})
const ctx = () => ({ signal: new AbortController().signal, onJob: async () => undefined })

describe('1080p in the capability map and price table', () => {
  it('offered up to 12 s (from the real-data check); Settings’ fallback says the same', () => {
    const v = modelInfo(OMNI, () => undefined)!.video!
    expect(v.resolutions).toContain('1080p')
    expect(v.longest?.['1080p']).toBe(12)
    // Settings shows Omni's options before a video model is chosen: the same as the map.
    expect(OMNI_VIDEO_FALLBACK).toMatchObject({
      durations: v.durations,
      defaultDuration: v.defaultDuration,
      resolutions: v.resolutions,
      longest: v.longest,
      aspectRatios: v.aspectRatios
    })
  })

  it('8,688 video tokens a second: 3 s is $0.312768; the bound adds the whole output limit', () => {
    const tables = { google: geminiPrices() }
    const est = costOf(
      estimateVideo(OMNI, { duration: 3, resolution: '1080p', extras: {} }, 0, 0)!,
      tables
    )
    expect(est.usd).toBeCloseTo(3 * 8688 * 12e-6, 6)
    const b = costOf(
      boundVideo(OMNI, { duration: 3, resolution: '1080p', extras: {} }, 40, 0)!,
      tables
    )
    expect(b.usd).toBeCloseTo(3 * 8688 * 12e-6 + 65536 * 9e-6 + (40 + 16) * 1.5e-6, 6)
  })

  it('the price line says it’s upscaled', () => {
    expect(modelInfo(OMNI, () => undefined)!.priceHint).toMatch(
      /^≈ \$0\.070 \/ s at 720p · \$0\.023 \/ s at 360p · \$0\.104 \/ s at 1080p \(upscaled by Google\)( · |$)/
    )
  })
})

describe('making a 1080p clip', () => {
  it('sends resolution "1080p" and "3s" in one streamed store: false POST, and the clip comes back inline', async () => {
    server = await startFakeGemini()
    const out = await runVideo(client(server.base), request(3), ctx(), { idleMs: 5_000 })
    expect(out.results).toHaveLength(1)
    expect(server.bodies).toHaveLength(1)
    expect(server.bodies[0]).toMatchObject({
      store: false,
      stream: true,
      response_format: { type: 'video', resolution: '1080p', duration: '3s' }
    })
    expect(server.calls.every((c) => c.path === '/v1beta/interactions')).toBe(true)
  })

  it('a length over 1080p’s longest is refused before anything is sent (a backstop)', async () => {
    server = await startFakeGemini()
    const err = await runVideo(client(server.base), request(13), ctx(), { idleMs: 5_000 }).then(
      () => {
        throw new Error('It should have failed.')
      },
      (e: unknown) => e as ProviderError
    )
    expect(err).toBeInstanceOf(ProviderError)
    expect(err.charged).toBe('no')
    expect(err.info.title).toBe('Too long at this resolution')
    expect(err.info.message).toBe(
      `Gemini Omni 1.2 Flash makes at most 12 s at ${LABEL}. Nothing was sent.`
    )
    expect(server.calls).toHaveLength(0)
  })
})

describe('every source of a clip’s length goes through the one fitting', () => {
  // 15 s asked for at 1080p (as a Settings default, a project's defaults or
  // the phone would send it): 12 s is estimated, OK'd and sent.
  const video = { duration: 15, resolution: '1080p', aspectRatio: '16:9' }
  const draft = (text: string, direct: boolean) => ({
    ...h!.draft(text, {
      chatModel: GEMINI_CHAT,
      imageModel: GEMINI_IMAGE,
      videoModel: GEMINI_VIDEO,
      video
    }),
    ...(direct ? { mode: 'direct' as const, directVideo: true } : {})
  })
  const replies = (ms: Message[]): Message[] => ms.filter((m) => m.role === 'assistant')
  const videoBodies = () =>
    h!.gemini.bodies.filter(
      (b) => (b.response_format as { type?: string } | undefined)?.type === 'video'
    )

  for (const origin of [undefined, 'phone'] as const) {
    it(`Direct${origin ? ' from the phone' : ''}: estimated, OK'd and sent as 12 s`, async () => {
      h = await chatHarness(`omni-1080p-direct${origin ? '-phone' : ''}`)
      const s = h.chat.createSession()
      const d = draft('A paper boat drifting on a pond', true)
      const est = await h.chat.estimate(s.id, d, origin)
      expect(est.models).toBe(`Direct: Gemini Omni 1.2 Flash · 12 s, ${LABEL}`)
      expect(est.cost.usd).toBeGreaterThan(12 * 8688 * 12e-6)
      expect(est.cost.usd).toBeLessThan(13 * 8688 * 12e-6)
      expect(est.confirm?.message).toMatch(
        /^Video is expensive: 12 s, 1080p \(upscaled by Google\), about \$1\.25/
      )
      const user = await h.chat.send(s.id, d, origin)
      await until(
        'the clip to wait for its OK',
        async () => (await h!.messages(s.id)).find((m) => m.id === user.id)?.status === 'waiting',
        harnessChanged(h)
      )
      // The OK is given on the PC.
      await h.chat.confirm(s.id, user.id, null, true)
      await until('the clip to be sent', () => videoBodies().length === 1, harnessChanged(h))
      expect(videoBodies()[0]).toMatchObject({
        response_format: { resolution: '1080p', duration: '12s' }
      })
      expect(h.jobs.all().find((j) => j.op === 'video')?.videoOptions).toMatchObject({
        duration: 12,
        resolution: '1080p'
      })
    })
  }

  it('create_video from a chat: the chat model is told 12 s, the OK says 12 s, and 12 s is sent', async () => {
    h = await chatHarness('omni-1080p-tool')
    const s = h.chat.createSession()
    await h.chat.send(s.id, draft('make a video of a kite', false))
    const waiting = async (): Promise<ReplyTool | undefined> =>
      replies(await h!.messages(s.id))
        .flatMap((m) => m.items ?? [])
        .find(
          (i): i is ReplyTool =>
            i.type === 'tool' && i.name === 'create_video' && i.status === 'waiting'
        )
    await until(
      'create_video to wait for its OK',
      async () => !!(await waiting()),
      harnessChanged(h)
    )
    const card = (await waiting())!
    expect(card.confirm?.message).toMatch(
      /^Video is expensive: 12 s, 1080p \(upscaled by Google\), /
    )
    const told = h.gemini.bodies
      .flatMap((b) =>
        Array.isArray(b.tools) ? (b.tools as { name?: string; description?: string }[]) : []
      )
      .find((t) => t.name === 'create_video')
    expect(told?.description).toMatch(/: 12 s, 1080p \(upscaled by Google\), 16:9 \(the user’s/)
    const a = replies(await h.messages(s.id)).at(-1)!
    await h.chat.confirm(s.id, a.id, card.key, true)
    await until('the clip to be sent', () => videoBodies().length === 1, harnessChanged(h))
    expect(videoBodies()[0]).toMatchObject({
      response_format: { resolution: '1080p', duration: '12s' }
    })
  })
})
