// Gemini Omni at 1080p and 4K (1.10.1, approved 2026-12-16). Groundwork:
//   - both clip waits are 290 s, so the app's own message always comes before
//     Electron's fetch (Undici) ends a request at 300 s;
//   - a clip whose answer doesn't start in time is lost, "may have been
//     charged", never sent again, its bound held until the month ends;
//   - one function (coerceVideoOptions) fits every clip's options: a
//     resolution's longest length, and the usual resolution (720p) when the
//     one asked for isn't listed (never the last listed);
//   - the estimate and the OK say the exact length and resolution sent;
//   - 1080p and 4K always read "(upscaled by Google)".
// Fake servers and temp folders only: no real API is called, nothing is charged.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
import type { VideoCaps } from '../src/shared/providers/types'
import { gate } from '../src/shared/gate'
import { optionValueLabel, videoResolutionLabel } from '../src/shared/options'
import { clipLabel, coerceVideoOptions, videoDurations } from '../src/shared/video-options'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import { VIDEO_NO_RETRY } from '../src/main/chat/service'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { ProviderError } from '../src/main/providers/types'
import { runVideo, VIDEO_START_MS, VIDEO_TIMING } from '../src/main/providers/gemini/video'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { FAKE_GEMINI_KEY, startFakeGemini, type FakeGemini } from '../tools/fake-gemini/server'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, until as untilEvent } from './until'

const OMNI = 'gemini-omni-1.2-flash'

let server: FakeGemini | undefined
let h: ChatHarness | undefined
afterEach(async () => {
  server?.releaseVideo()
  await server?.close()
  server = undefined
  h?.gemini.releaseVideo()
  await h?.close()
  h = undefined
})

/**
 * The client's wait for a clip's answer to start, timed from when the fake
 * has its POST and holds it (round 1 of the review, finding 3): never from
 * before the request arrives, however slow the machine.
 */
const fromHeld =
  (fake: FakeGemini) =>
  (ms: number, fire: () => void): (() => void) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancelled = false
    void fake.whenHeld().then(() => {
      if (!cancelled) timer = setTimeout(fire, ms)
    })
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }

const caps = (o: Partial<VideoCaps> = {}): VideoCaps => ({
  durations: [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  defaultDuration: 5,
  resolutions: ['360p', '720p', '1080p', '4k'],
  aspectRatios: ['16:9', '9:16'],
  audio: true,
  imageToVideo: true,
  extras: [],
  ...o
})

describe('one function fits every clip’s options', () => {
  it('a resolution that isn’t listed falls back to 720p, never to the last listed (4K)', () => {
    const v = coerceVideoOptions({ duration: 5, resolution: '8k', aspectRatio: '16:9' }, caps())
    expect(v.resolution).toBe('720p')
    // No 720p listed: the first one (the cheapest in the map's order).
    expect(
      coerceVideoOptions({ resolution: '8k' }, caps({ resolutions: ['1080p', '4k'] })).resolution
    ).toBe('1080p')
  })

  it('a length over its resolution’s longest becomes the longest; other resolutions keep it', () => {
    const c = caps({ longest: { '1080p': 6, '4k': 3 } })
    expect(coerceVideoOptions({ duration: 15, resolution: '4k' }, c)).toMatchObject({
      duration: 3,
      resolution: '4k'
    })
    expect(coerceVideoOptions({ duration: 10, resolution: '1080p' }, c).duration).toBe(6)
    expect(coerceVideoOptions({ duration: 4, resolution: '1080p' }, c).duration).toBe(4)
    expect(coerceVideoOptions({ duration: 15, resolution: '720p' }, c).duration).toBe(15)
    expect(videoDurations(c, '4k')).toEqual([3])
    expect(videoDurations(c, '1080p')).toEqual([3, 4, 5, 6])
    expect(videoDurations(c, '720p')).toEqual(c.durations)
  })

  it('the estimate and the OK say it as sent: “3 s, 4K (upscaled by Google)”', () => {
    expect(clipLabel({ duration: 3, resolution: '4k' })).toBe('3 s, 4K (upscaled by Google)')
    expect(clipLabel({ duration: 5, resolution: '720p' })).toBe('5 s, 720p')
  })
})

describe('labels', () => {
  it('1080p and 4K always read “(upscaled by Google)”; 360p and 720p as they are', () => {
    expect(videoResolutionLabel('1080p')).toBe('1080p (upscaled by Google)')
    expect(videoResolutionLabel('4k')).toBe('4K (upscaled by Google)')
    expect(videoResolutionLabel('720p')).toBe('720p')
    expect(videoResolutionLabel('360p')).toBe('360p')
    // What was sent and the gallery's details use the same words (8K as in 1.10.0).
    expect(optionValueLabel('resolution', '4k')).toBe('4K (upscaled by Google)')
    expect(optionValueLabel('image_size', '8K')).toBe('8K (upscaled by Google)')
    expect(optionValueLabel('duration', 5)).toBe('5')
  })

  it('a clip’s OK says its length and resolution', () => {
    const need = gate({
      estimate: { lines: [], usd: 0.52, unknown: false, estimated: true },
      spending: DEFAULT_SETTINGS.spending,
      today: { spent: 0, reserved: 0 },
      video: true,
      clip: '5 s, 1080p (upscaled by Google)'
    })
    expect(need?.reason).toBe('video')
    expect(need?.message).toMatch(
      /^Video is expensive: 5 s, 1080p \(upscaled by Google\), about \$0\.52/
    )
  })
})

describe('the waits', () => {
  it('both are 290 s: the app’s own message always comes before Electron’s fetch ends it at 300 s', () => {
    expect(VIDEO_START_MS).toBe(290_000)
    expect(VIDEO_TIMING).toEqual({ idleMs: 290_000, startMs: 290_000 })
  })

  it('no answer in time (Google sends nothing until a clip is done): lost, may have been charged, one POST', async () => {
    server = await startFakeGemini({ scenario: 'late' })
    server.holdVideo()
    const client = new GeminiClient({
      base: server.base,
      fetcher: createFetcher(),
      streamFetcher: createStreamFetcher(),
      getKey: async () => FAKE_GEMINI_KEY,
      startTimer: fromHeld(server)
    })
    const jobs: unknown[] = []
    const err = await runVideo(
      client,
      {
        model: OMNI,
        prompt: 'a paper boat on a pond',
        options: { duration: 3, resolution: '360p', aspectRatio: '16:9', extras: {} },
        inputs: []
      },
      { signal: new AbortController().signal, onJob: async (j) => void jobs.push(j) },
      // The clock is what's tested here: a short wait for the headers, from
      // when the fake has the POST (fromHeld).
      { idleMs: 5_000, startMs: 50 }
    ).then(
      () => {
        throw new Error('It should have failed.')
      },
      (e: unknown) => e
    )
    expect(err).toBeInstanceOf(ProviderError)
    const pe = err as ProviderError
    expect(pe.charged).toBe('maybe')
    expect(pe.info).toMatchObject({
      kind: 'timeout',
      title: 'Google took too long',
      retryable: false
    })
    expect(pe.info.message).toMatch(/didn’t answer in time \(the app waits 290 s/)
    expect(pe.info.message).toMatch(/It may have been charged\.$/)
    expect(pe.info.message).not.toMatch(/Try again/)
    expect(jobs).toEqual([])
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
    expect(server.calls.every((c) => c.path === '/v1beta/interactions')).toBe(true)
  })
})

describe('create_video from a chat', () => {
  it('the chat model is told “4 s, 360p, 16:9”, and the OK says “4 s, 360p”', async () => {
    h = await chatHarness('omni-tool-clip')
    h.gemini.holdVideo()
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('make a video of a kite', {
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        videoModel: GEMINI_VIDEO,
        video: { duration: 4, resolution: '360p', aspectRatio: '16:9' }
      })
    )
    const waiting = async (): Promise<ReplyTool | undefined> =>
      (await h!.messages(s.id))
        .filter((m) => m.role === 'assistant')
        .flatMap((m) => m.items ?? [])
        .find(
          (i): i is ReplyTool =>
            i.type === 'tool' && i.name === 'create_video' && i.status === 'waiting'
        )
    await untilEvent(
      'create_video to wait for its OK',
      async () => !!(await waiting()),
      harnessChanged(h)
    )
    expect((await waiting())?.confirm?.message).toMatch(/^Video is expensive: 4 s, 360p, about /)
    const told = h.gemini.bodies
      .flatMap((b) =>
        Array.isArray(b.tools) ? (b.tools as { name?: string; description?: string }[]) : []
      )
      .find((t) => t.name === 'create_video')
    expect(told?.description).toMatch(/: 4 s, 360p, 16:9 \(the user’s settings/)
  })
})

describe('a Direct clip that doesn’t start in time, in the chat', () => {
  const video = { duration: 4, resolution: '360p', aspectRatio: '16:9' }
  const directDraft = (text: string) => ({
    ...h!.draft(text, {
      chatModel: GEMINI_CHAT,
      imageModel: GEMINI_IMAGE,
      videoModel: GEMINI_VIDEO,
      video
    }),
    mode: 'direct' as const,
    directVideo: true
  })
  const replies = (ms: Message[]): Message[] => ms.filter((m) => m.role === 'assistant')
  const card = (m: Message | undefined): ReplyTool | undefined =>
    (m?.items ?? []).find((i): i is ReplyTool => i.type === 'tool' && i.key === 'direct-video')

  it('the estimate and the OK say “4 s, 360p”; cut: failed, may have been charged, held to the month’s end, never sent again', async () => {
    h = await chatHarness(
      'omni-late',
      {},
      { videoTiming: { idleMs: 10_000, startMs: 50 }, geminiStartTimer: fromHeld }
    )
    h.geminiKey.value = h.geminiKey.value.replace(/^(sk-fake-gemini-)[a-z]+-/, '$1late-')
    h.gemini.holdVideo()
    const s = h.chat.createSession()
    const draft = directDraft('A paper boat drifting on a pond')
    const est = await h.chat.estimate(s.id, draft)
    expect(est.models).toBe('Direct: Gemini Omni 1.2 Flash · 4 s, 360p')
    expect(est.confirm?.message).toMatch(/^Video is expensive: 4 s, 360p, about /)
    const user = await h.chat.send(s.id, draft)
    await untilEvent(
      'the clip to wait for its OK',
      async () => (await h!.messages(s.id)).find((m) => m.id === user.id)?.status === 'waiting',
      harnessChanged(h)
    )
    await h.chat.confirm(s.id, user.id, null, true)
    await untilEvent(
      'the reply to fail',
      async () => replies(await h!.messages(s.id))[0]?.status === 'failed',
      harnessChanged(h)
    )
    const a = replies(await h.messages(s.id))[0]
    expect(a.charged).toBe('maybe')
    expect(card(a)?.status).toBe('failed')
    expect(card(a)?.error?.title).toBe('Google took too long')
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'video')!
    expect(h.jobs.get(job.id)).toMatchObject({ state: 'failed', maybeCharged: true })
    // Its bound stays held (the month's end); never sent again.
    expect(h.spend.todayVideo().reserved).toBeGreaterThan(0.3)
    await expect(h.chat.retry(s.id, a.id)).rejects.toThrow(VIDEO_NO_RETRY)
    const posts = h.gemini.calls.filter(
      (c) => c.method === 'POST' && c.path === '/v1beta/interactions'
    )
    expect(posts).toHaveLength(1)
  })
})
