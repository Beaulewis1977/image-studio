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
  forgetVideo,
  resumeVideo,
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
const QUICK: VideoTiming = { pollMs: 5, deadlineMs: 5_000, idleMs: 5_000 }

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
  it('only gemini-omni-1.2-flash, 3–15 s, 360p and 720p, 16:9 and 9:16, up to 6 images', () => {
    const m = modelInfo(OMNI, () => undefined)!
    expect(m.video).toMatchObject({
      resolutions: ['360p', '720p'],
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
    expect(estimateVideo(OMNI, { duration: 5, resolution: '1080p', extras: {} })).toBeNull()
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
  it('stored and streamed, the length always sent; the id is journaled first; the clip comes back inline', async () => {
    server = await startFakeGemini()
    const order: string[] = []
    const out = await runVideo(
      client(server.base),
      request(),
      ctx((h) => {
        order.push(`job:${h.id}`)
        expect(h.data).toEqual({ kept: true })
      }),
      QUICK
    )
    order.push('done')
    expect(order[0]).toMatch(/^job:v1_omni/)
    const body = server.bodies.at(-1)!
    expect(body).toMatchObject({
      model: OMNI,
      store: true,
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

  it('a dropped stream is checked by its id (one POST), and the clip still comes back', async () => {
    server = await startFakeGemini({ scenario: 'drop' })
    const jobs: string[] = []
    const out = await runVideo(
      client(server.base),
      request(),
      ctx((h) => jobs.push(h.id)),
      QUICK
    )
    expect(out.results).toHaveLength(1)
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
    const v = server.videos.get(jobs[0])!
    expect(v.checks).toBeGreaterThanOrEqual(2)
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

  it('Stop while it’s being made: no clip, maybe charged, and nothing is sent again', async () => {
    server = await startFakeGemini()
    server.holdVideo()
    const stop = new AbortController()
    let id = ''
    const running = runVideo(
      client(server.base),
      request(),
      ctx((h) => {
        id = h.id
        stop.abort()
      }, stop.signal),
      QUICK
    )
    const err = (await running.catch((e: unknown) => e)) as ProviderError
    expect(err.info.kind).toBe('cancelled')
    expect(err.charged).toBe('maybe')
    server.releaseVideo()
    // Google still finishes it: checked by its id, it comes back (paid, so it's saved).
    const later = await resumeVideo(
      client(server.base),
      { provider: 'google', op: 'video', id },
      ctx(),
      OMNI,
      QUICK
    )
    expect(later.results).toHaveLength(1)
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
  })
})

describe('after a restart, and deleting at Google', () => {
  it('a clip is checked by its id until it’s done (never sent again)', async () => {
    server = await startFakeGemini({ scenario: 'drop' })
    let id = ''
    await runVideo(
      client(server.base),
      request(),
      ctx((h) => (id = h.id)),
      {
        ...QUICK,
        // Pretend the app closed: nothing more is checked in this run.
        deadlineMs: 0
      }
    ).catch(() => undefined)
    const posts = server.calls.filter((c) => c.method === 'POST').length
    const out = await resumeVideo(
      client(server.base),
      { provider: 'google', op: 'video', id },
      ctx(),
      OMNI,
      QUICK
    )
    expect(out.results).toHaveLength(1)
    expect(server.calls.filter((c) => c.method === 'POST').length).toBe(posts)
  })

  it('a clip Google no longer has is over (terminal, maybe charged)', async () => {
    server = await startFakeGemini({ scenario: 'gone' })
    const err = await runVideo(client(server.base), request(), ctx(), QUICK).then(
      shouldFail,
      (e: unknown) => e as ProviderError
    )
    expect(err.info.terminal).toBe(true)
    expect(err.charged).toBe('maybe')
  })

  it('forget deletes the interaction; one already gone counts as deleted; a failure throws (tried again later)', async () => {
    server = await startFakeGemini()
    let id = ''
    await runVideo(
      client(server.base),
      request(),
      ctx((h) => (id = h.id)),
      QUICK
    )
    const h = { provider: 'google', op: 'video' as const, id }
    await forgetVideo(client(server.base), h)
    expect(server.videos.get(id)!.deleted).toBe(true)
    await forgetVideo(client(server.base), h)
    server.setScenario('deletefail')
    let id2 = ''
    await runVideo(
      client(server.base),
      request(),
      ctx((x) => (id2 = x.id)),
      QUICK
    )
    await expect(forgetVideo(client(server.base), { ...h, id: id2 })).rejects.toBeInstanceOf(
      ProviderError
    )
    expect(server.videos.get(id2)!.deleted).toBe(false)
  })

  it('only interaction ids go in the address', () => {
    const c = client('http://127.0.0.1:1/v1beta')
    expect(() => c.url('/interactions/../models')).toThrow()
    expect(() => c.url('/interactions/v1_ok-1')).not.toThrow()
    expect(() => c.url('/files/abc')).toThrow()
  })

  it('the fake MP4 is shaped like one', () => {
    expect(fakeMp4('x').subarray(4, 8).toString()).toBe('ftyp')
  })
})

describe('PR #28 review (Codex, 0e6ac89): the stream and the clip check', () => {
  const key = (scenario: string) => FAKE_GEMINI_KEY.replace('-ok-', `-${scenario}-`)

  it('the streamed POST has the same answer limit as a GET: a clip over it is over, never read whole (P1 #5)', async () => {
    server = await startFakeGemini()
    const small: VideoTiming = { ...QUICK, maxAnswerBytes: 64 * 1024 }
    const err = await runVideo(client(server.base, key('bigclip')), request(), ctx(), small).then(
      shouldFail,
      (e: ProviderError) => e
    )
    expect(err.info).toMatchObject({ title: 'The video is too large', terminal: true })
    expect(err.charged).toBe('maybe')
    // Checked by its id, the same limit holds.
    const id = server.bodies.length ? [...server.videos.keys()].at(-1)! : ''
    const again = await resumeVideo(
      client(server.base, key('bigclip')),
      { provider: 'google', op: 'video', id, data: { kept: true } },
      ctx(),
      OMNI,
      small
    ).then(shouldFail, (e: ProviderError) => e)
    expect(again.info.title).toBe('The video is too large')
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

  it('an MP4 is a whole ftyp box with another box after it (P1 #5)', () => {
    expect(isMp4(fakeMp4('x'))).toBe(true)
    expect(isMp4(Buffer.from('not an mp4 at all, just some bytes'))).toBe(false)
    // "ftyp" in place, but the box is longer than the file.
    const cut = Buffer.from(fakeMp4('x').subarray(0, 20))
    expect(isMp4(cut)).toBe(false)
    expect(isMp4(new Uint8Array(0))).toBe(false)
  })
})
