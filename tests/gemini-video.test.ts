// Gemini Omni video (Phase 9b): the provider against its fake server. Fake
// servers only: no real API is ever called and nothing is charged.

import { afterEach, describe, expect, it } from 'vitest'
import { costOf } from '../src/shared/pricing'
import { ProviderError, type ContextImage, type JobHandle } from '../src/main/providers/types'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { modelInfo } from '../src/main/providers/gemini/capabilities'
import { boundVideo, estimateVideo, geminiPrices } from '../src/main/providers/gemini/prices'
import { isMp4 } from '../src/main/media/video-info'
import {
  ClipBytes,
  runVideo,
  videoUsage,
  type VideoTiming
} from '../src/main/providers/gemini/video'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import {
  FAKE_GEMINI_KEY,
  fakeMp4,
  startFakeGemini,
  type FakeGemini
} from '../tools/fake-gemini/server'

const OMNI = 'gemini-omni-1.2-flash'

/** A call that was meant to fail didn't. */
const shouldFail = (): ProviderError => {
  throw new Error('It should have failed.')
}
const QUICK: VideoTiming = { idleMs: 5_000 }

let server: FakeGemini | undefined
afterEach(async () => {
  await server?.close()
  server = undefined
})

function client(base: string, key = FAKE_GEMINI_KEY): GeminiClient {
  return new GeminiClient({
    base,
    fetcher: createFetcher(),
    streamFetcher: createStreamFetcher(),
    getKey: async () => key
  })
}

const img = (handle: string): ContextImage => ({
  assetId: handle,
  handle,
  mime: 'image/png',
  load: async () => new Uint8Array([1, 2, 3])
})

const request = (
  o: Partial<{ duration: number; resolution: string; inputs: ContextImage[] }> = {}
) => ({
  model: OMNI,
  prompt: 'a paper boat on a pond',
  options: {
    duration: o.duration ?? 5,
    resolution: o.resolution ?? '720p',
    aspectRatio: '9:16',
    extras: {}
  },
  inputs: o.inputs ?? []
})

function ctx(
  onJob: (h: JobHandle) => void = () => undefined,
  signal = new AbortController().signal
) {
  return { signal, onJob: async (h: JobHandle) => onJob(h) }
}

describe('Omni in the capability map and price table', () => {
  it('only gemini-omni-1.2-flash, 3–15 s, 360p and 720p (1080p and 4K: 1.10.1), 16:9 and 9:16, up to 6 images', () => {
    const m = modelInfo(OMNI, () => undefined)!
    expect(m.video).toMatchObject({
      resolutions: ['360p', '720p', '1080p', '4k'],
      aspectRatios: ['16:9', '9:16'],
      audio: true,
      imageToVideo: true,
      maxInputImages: 6,
      twoImageMaxDuration: 10,
      defaultDuration: 5
    })
    expect(m.video!.durations).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
    // No Veo (all shut down in the Gemini API) and not Omni 1.1 (it becomes 1.2 on Dec 3).
    expect(modelInfo('gemini-omni-1.1-flash', () => undefined)).toBeNull()
    expect(modelInfo('veo-3.1-generate-preview', () => undefined)).toBeNull()
  })

  it('a clip costs its video tokens per second: 3 s at 360p is $0.069516, 5 s at 720p $0.34752', () => {
    const tables = { google: geminiPrices() }
    const at = (duration: number, resolution: string) =>
      costOf(estimateVideo(OMNI, { duration, resolution, extras: {} }, 0, 0)!, tables).usd
    expect(at(3, '360p')).toBeCloseTo(0.069516, 6)
    expect(at(5, '720p')).toBeCloseTo(0.34752, 6)
    // The length is clamped to what the model takes (never sent out of range).
    expect(at(30, '360p')).toBeCloseTo(15 * 1931 * 12e-6, 6)
    // A resolution it doesn't offer has no price (it isn't sent).
    expect(estimateVideo(OMNI, { duration: 5, resolution: '8k', extras: {} })).toBeNull()
  })

  it('the bound counts the whole output limit as thinking (Google doesn’t say how much it thinks)', () => {
    const tables = { google: geminiPrices() }
    const b = costOf(
      boundVideo(OMNI, { duration: 3, resolution: '360p', extras: {} }, 40, 1)!,
      tables
    )
    // 5,793 video tokens at $12/M, 65,536 at $9/M, input (40 + 16 + 2,240) at $1.50/M.
    expect(b.usd).toBeCloseTo(5793 * 12e-6 + 65536 * 9e-6 + (40 + 16 + 2240) * 1.5e-6, 6)
    expect(b.lines.every((l) => l.category === 'video')).toBe(true)
  })

  it('usage: video tokens at the video price, thinking as output, input as input', () => {
    const lines = videoUsage(
      OMNI,
      {
        total_input_tokens: 1140,
        total_output_tokens: 28960,
        output_tokens_by_modality: [{ modality: 'video', tokens: 28960 }],
        total_thought_tokens: 400
      },
      true
    )
    const cost = costOf(lines, { google: geminiPrices() })
    expect(cost.usd).toBeCloseTo(28960 * 12e-6 + 400 * 9e-6 + 1140 * 1.5e-6, 8)
  })
})

describe('making a clip', () => {
  it('one streamed request, store: false (not kept as a stored interaction), the length always sent; the id is journaled first; the clip comes back inline', async () => {
    server = await startFakeGemini()
    const order: string[] = []
    const out = await runVideo(
      client(server.base),
      request(),
      ctx((h) => {
        order.push(`job:${h.id}`)
        expect(h.data).toBeUndefined()
      }),
      QUICK
    )
    order.push('done')
    expect(order[0]).toMatch(/^job:v1_omni/)
    const body = server.bodies.at(-1)!
    expect(body).toMatchObject({
      model: OMNI,
      store: false,
      stream: true,
      response_format: { type: 'video', duration: '5s', resolution: '720p', aspect_ratio: '9:16' }
    })
    // Never background, task or delivery: only what the docs confirm.
    expect(body).not.toHaveProperty('background')
    expect(body).not.toHaveProperty('generation_config')
    expect(body.response_format).not.toHaveProperty('delivery')
    const r = out.results[0]
    expect(r.kind).toBe('bytes')
    expect(r.kind === 'bytes' && r.image.mime).toBe('video/mp4')
    expect(r.kind === 'bytes' && Buffer.from(r.image.bytes).subarray(4, 8).toString()).toBe('ftyp')
    expect(costOf(out.usage, { google: geminiPrices() }).usd).toBeCloseTo(
      5 * 5792 * 12e-6 + 400 * 9e-6 + 20 * 1.5e-6,
      8
    )
    // The key only in the header, never in the address.
    expect(server.calls.every((c) => !c.keyInUrl && c.keyed)).toBe(true)
  })

  it('start images go inline; more than 6 are refused before anything is sent', async () => {
    server = await startFakeGemini()
    await runVideo(client(server.base), request({ inputs: [img('img_1')] }), ctx(), QUICK)
    const content = (server.bodies.at(-1)!.input as { content: { type: string }[] }[])[0].content
    expect(content.map((c) => c.type)).toEqual(['text', 'image'])
    const n = server.bodies.length
    const many = Array.from({ length: 7 }, (_, i) => img(`img_${i}`))
    const err = await runVideo(client(server.base), request({ inputs: many }), ctx(), QUICK).catch(
      (e: unknown) => e
    )
    expect(err).toBeInstanceOf(ProviderError)
    expect((err as ProviderError).charged).toBe('no')
    expect(server.bodies.length).toBe(n)
  })

  it('two images (a first and last frame) longer than 10 s are refused before sending', async () => {
    server = await startFakeGemini()
    const err = await runVideo(
      client(server.base),
      request({ duration: 12, inputs: [img('a'), img('b')] }),
      ctx(),
      QUICK
    ).then(shouldFail, (e: unknown) => e as ProviderError)
    expect((err as ProviderError).info.title).toBe('Too long for two images')
    expect(server.bodies.length).toBe(0)
  })

  it('a dropped stream after Google has it: over, may have been charged, never checked or sent again', async () => {
    server = await startFakeGemini({ scenario: 'drop' })
    const err = await runVideo(client(server.base), request(), ctx(), QUICK).then(
      shouldFail,
      (e: unknown) => e as ProviderError
    )
    expect(err.charged).toBe('maybe')
    expect(err.info.terminal).toBe(true)
    // One POST, and nothing else at Google (no GET by id).
    expect(server.calls.map((c) => c.method)).toEqual(['POST'])
  })

  it('an error answered before the stream starts isn’t charged (402)', async () => {
    server = await startFakeGemini({ scenario: 'payment' })
    const err = await runVideo(client(server.base), request(), ctx(), QUICK).then(
      shouldFail,
      (e: unknown) => e as ProviderError
    )
    expect(err.charged).toBe('no')
  })

  it('a blocked prompt isn’t charged; a failed clip may have been', async () => {
    server = await startFakeGemini({ scenario: 'blocked' })
    const blocked = await runVideo(client(server.base), request(), ctx(), QUICK).then(
      shouldFail,
      (e: unknown) => e as ProviderError
    )
    expect(blocked.info.kind).toBe('moderation')
    expect(blocked.charged).toBe('no')
    server.setScenario('videofail')
    const failed = await runVideo(client(server.base), request(), ctx(), QUICK).then(
      shouldFail,
      (e: unknown) => e as ProviderError
    )
    expect(failed.charged).toBe('maybe')
    expect(failed.info.terminal).toBe(true)
  })

  it('a clip sent only as a link isn’t downloaded (no other host is used)', async () => {
    server = await startFakeGemini({ scenario: 'uri' })
    const err = await runVideo(client(server.base), request(), ctx(), QUICK).then(
      shouldFail,
      (e: unknown) => e as ProviderError
    )
    expect(err.info.title).toBe('The video came back as a link')
    expect(server.calls.every((c) => c.path.startsWith('/v1beta/interactions'))).toBe(true)
  })

  it('Stop while it’s being made: no clip, maybe charged, and nothing is sent or checked again', async () => {
    server = await startFakeGemini()
    server.holdVideo()
    const stop = new AbortController()
    const running = runVideo(
      client(server.base),
      request(),
      ctx(() => stop.abort(), stop.signal),
      QUICK
    )
    const err = (await running.catch((e: unknown) => e)) as ProviderError
    expect(err.info.kind).toBe('cancelled')
    expect(err.charged).toBe('maybe')
    server.releaseVideo()
    expect(server.calls.map((c) => c.method)).toEqual(['POST'])
  })

  it('the final check runs as the last step before the POST: one that throws sends nothing', async () => {
    server = await startFakeGemini()
    const order: string[] = []
    const err = await runVideo(
      client(server.base),
      {
        ...request(),
        inputs: [
          { ...img('img_1'), load: async () => (order.push('load'), new Uint8Array([1, 2, 3])) }
        ]
      },
      {
        ...ctx(),
        beforeSend: () => {
          order.push('check')
          throw new ProviderError(
            { kind: 'spend_limit', title: 'Your limits changed', message: 'x' },
            'no'
          )
        }
      },
      QUICK
    ).then(shouldFail, (e: unknown) => e as ProviderError)
    expect(err.info.title).toBe('Your limits changed')
    expect(order).toEqual(['load', 'check'])
    expect(server.calls).toHaveLength(0)
  })

  it('the fake MP4 is shaped like one', () => {
    expect(fakeMp4('x').subarray(4, 8).toString()).toBe('ftyp')
  })
})

describe('PR #28 review (Codex, 0e6ac89): the stream and the clip check', () => {
  const key = (scenario: string) => FAKE_GEMINI_KEY.replace('-ok-', `-${scenario}-`)

  it('the stream has an answer limit: a clip over it is over (may have been charged), never read whole', async () => {
    server = await startFakeGemini()
    const small: VideoTiming = { ...QUICK, maxAnswerBytes: 64 * 1024 }
    const err = await runVideo(client(server.base, key('bigclip')), request(), ctx(), small).then(
      shouldFail,
      (e: ProviderError) => e
    )
    expect(err.info).toMatchObject({ title: 'The video is too large', terminal: true })
    expect(err.charged).toBe('maybe')
    expect(server.calls.map((c) => c.method)).toEqual(['POST'])
    // Under the limit (the default), the same clip comes back whole.
    const ok = await runVideo(client(server.base, key('bigclip')), request(), ctx(), QUICK)
    const r = ok.results[0]
    expect(r.kind === 'bytes' && r.image.bytes.byteLength).toBeGreaterThan(200 * 1024)
  })

  it('base64 deltas are decoded as they come, whatever their split', () => {
    const bytes = fakeMp4('split me at odd places')
    const b64 = bytes.toString('base64')
    const c = new ClipBytes()
    for (const n of [1, 2, 5, 3, 7]) {
      let at = 0
      const into = new ClipBytes()
      while (at < b64.length) {
        into.push(b64.slice(at, at + n), 'video/mp4')
        at += n
      }
      expect(Buffer.from(into.bytes()).equals(bytes)).toBe(true)
    }
    c.push(b64)
    expect(c.mime).toBe('')
    expect(Buffer.from(c.bytes()).equals(bytes)).toBe(true)
  })

  it('an MP4 is whole top-level boxes whose sizes add up to the file’s length (round 3, rule 7)', () => {
    expect(isMp4(fakeMp4('x'))).toBe(true)
    expect(isMp4(Buffer.from('not an mp4 at all, just some bytes'))).toBe(false)
    // "ftyp" in place, but the box is longer than the file.
    expect(isMp4(Buffer.from(fakeMp4('x').subarray(0, 20)))).toBe(false)
    // Cut off in its last box, or with bytes after it: not whole.
    const whole = fakeMp4('a longer seed for the mdat box')
    expect(isMp4(whole.subarray(0, whole.length - 3))).toBe(false)
    expect(isMp4(Buffer.concat([whole, Buffer.from([0, 0, 0])]))).toBe(false)
    expect(
      isMp4(
        Buffer.concat([
          whole,
          Buffer.from('00000008free', 'hex').subarray(0, 4),
          Buffer.from('free')
        ])
      )
    ).toBe(true)
    expect(isMp4(new Uint8Array(0))).toBe(false)
  })
})

describe('PR #28 review (Codex, 9658d90): the stream', () => {
  const key = (scenario: string) => FAKE_GEMINI_KEY.replace('-ok-', `-${scenario}-`)

  it('the final check runs after the key is read, as the very last step before the POST (finding 1)', async () => {
    server = await startFakeGemini()
    const order: string[] = []
    const slow = new GeminiClient({
      base: server.base,
      fetcher: createFetcher(),
      streamFetcher: createStreamFetcher(),
      getKey: async () => {
        // eslint-disable-next-line no-restricted-syntax -- a slow key (20 ms) makes a wrong order visible; it can't fail the right one
        await new Promise((r) => setTimeout(r, 20))
        order.push('key')
        return FAKE_GEMINI_KEY
      }
    })
    await runVideo(
      slow,
      request(),
      {
        ...ctx(),
        beforeSend: () => void order.push(`check (${server!.calls.length} sent)`)
      },
      QUICK
    )
    expect(order).toEqual(['key', 'check (0 sent)'])
    expect(server.calls.map((c) => c.method)).toEqual(['POST'])
  })

  it('a connection reset after interaction.completed keeps the clip and its usage (finding 3)', async () => {
    server = await startFakeGemini()
    const out = await runVideo(client(server.base, key('resetafter')), request(), ctx(), QUICK)
    expect(out.results).toHaveLength(1)
    const r = out.results[0]
    expect(r.kind === 'bytes' && isMp4(r.image.bytes)).toBe(true)
    expect(costOf(out.usage, { google: geminiPrices() }).usd).toBeGreaterThan(0)
  })

  it('a header-only MP4 (an ftyp box and nothing else, or an empty mdat) isn’t a clip (finding 6)', () => {
    const whole = fakeMp4('x')
    expect(isMp4(whole)).toBe(true)
    // The fake's ftyp box is its first 24 bytes: cut exactly there.
    expect(isMp4(whole.subarray(0, 24))).toBe(false)
    expect(
      isMp4(Buffer.concat([whole.subarray(0, 24), Buffer.from('000000086d646174', 'hex')]))
    ).toBe(false)
  })
})
