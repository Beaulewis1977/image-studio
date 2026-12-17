// Gemini Omni at 4K (1.10.1, approved 2026-12-16): upscaled by Google,
// inline in the same streamed `store: false` request, sent as `4k` (the
// API's spelling), and offered up to 4 s (the real-data check timed a 3 s
// clip; longer lengths are estimated from it). Its own commit and test file,
// so it can be dropped alone.
// Fake servers and temp folders only: no real API is called, nothing is
// charged.

import { afterEach, describe, expect, it } from 'vitest'
import { costOf } from '../src/shared/pricing'
import { coerceVideoOptions } from '../src/shared/video-options'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { modelInfo } from '../src/main/providers/gemini/capabilities'
import { boundVideo, estimateVideo, geminiPrices } from '../src/main/providers/gemini/prices'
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
const LABEL = '4K (upscaled by Google)'

let server: FakeGemini | undefined
let h: ChatHarness | undefined
afterEach(async () => {
  await server?.close()
  server = undefined
  await h?.close()
  h = undefined
})

describe('4K in the capability map and price table', () => {
  it('offered as `4k`, up to 4 s (from the real-data check)', () => {
    const v = modelInfo(OMNI, () => undefined)!.video!
    expect(v.resolutions).toEqual(['360p', '720p', '1080p', '4k'])
    expect(v.longest).toEqual({ '1080p': 12, '4k': 4 })
  })

  it('a resolution that isn’t listed still falls back to 720p, never to 4K', () => {
    const v = modelInfo(OMNI, () => undefined)!.video!
    expect(coerceVideoOptions({ duration: 5, resolution: '8k' }, v).resolution).toBe('720p')
  })

  it('17,376 video tokens a second: 3 s is $0.625536; the bound adds the whole output limit', () => {
    const tables = { google: geminiPrices() }
    const est = costOf(
      estimateVideo(OMNI, { duration: 3, resolution: '4k', extras: {} }, 0, 0)!,
      tables
    )
    expect(est.usd).toBeCloseTo(3 * 17376 * 12e-6, 6)
    const b = costOf(
      boundVideo(OMNI, { duration: 3, resolution: '4k', extras: {} }, 40, 0)!,
      tables
    )
    expect(b.usd).toBeCloseTo(3 * 17376 * 12e-6 + 65536 * 9e-6 + (40 + 16) * 1.5e-6, 6)
  })

  it('the price line says it’s upscaled', () => {
    expect(modelInfo(OMNI, () => undefined)!.priceHint).toMatch(
      / · \$0\.209 \/ s at 4K \(upscaled by Google\)$/
    )
  })
})

describe('making a 4K clip', () => {
  it('sends resolution "4k" (lowercase) and "3s" in one streamed store: false POST', async () => {
    server = await startFakeGemini()
    const client = new GeminiClient({
      base: server.base,
      fetcher: createFetcher(),
      streamFetcher: createStreamFetcher(),
      getKey: async () => FAKE_GEMINI_KEY
    })
    const out = await runVideo(
      client,
      {
        model: OMNI,
        prompt: 'a paper boat on a pond',
        options: { duration: 3, resolution: '4k', aspectRatio: '16:9', extras: {} },
        inputs: []
      },
      { signal: new AbortController().signal, onJob: async () => undefined },
      { idleMs: 5_000 }
    )
    expect(out.results).toHaveLength(1)
    expect(server.bodies[0]).toMatchObject({
      store: false,
      stream: true,
      response_format: { type: 'video', resolution: '4k', duration: '3s' }
    })
  })

  it('Direct: 15 s asked for is estimated, OK’d and sent as 4 s at 4K', async () => {
    h = await chatHarness('omni-4k-direct')
    const s = h.chat.createSession()
    const d = {
      ...h.draft('A paper boat drifting on a pond', {
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        videoModel: GEMINI_VIDEO,
        video: { duration: 15, resolution: '4k', aspectRatio: '16:9' }
      }),
      mode: 'direct' as const,
      directVideo: true
    }
    const est = await h.chat.estimate(s.id, d)
    expect(est.models).toBe(`Direct: Gemini Omni 1.2 Flash · 4 s, ${LABEL}`)
    expect(est.confirm?.message).toMatch(
      /^Video is expensive: 4 s, 4K \(upscaled by Google\), about \$0\.83/
    )
    const user = await h.chat.send(s.id, d)
    await until(
      'the clip to wait for its OK',
      async () => (await h!.messages(s.id)).find((m) => m.id === user.id)?.status === 'waiting',
      harnessChanged(h)
    )
    await h.chat.confirm(s.id, user.id, null, true)
    const videoBodies = () =>
      h!.gemini.bodies.filter(
        (b) => (b.response_format as { type?: string } | undefined)?.type === 'video'
      )
    await until('the clip to be sent', () => videoBodies().length === 1, harnessChanged(h))
    expect(videoBodies()[0]).toMatchObject({
      response_format: { resolution: '4k', duration: '4s' }
    })
  })
})
