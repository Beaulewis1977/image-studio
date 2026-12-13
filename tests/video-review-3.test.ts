// Codex's review of PR #28 on 9870edc, one test per fix: Stop while the clip
// is written down sends nothing (Direct and create_video); a journal write for
// Google's id that fails keeps the clip; Stop while the key is read isn't
// charged; the timeout covers an error body; a failed write before sending
// leaves nothing "submitting"; an empty extended-size mdat isn't media.
// Fake servers and temp folders only: no real API is called, nothing is charged.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import type { JobRecord } from '../src/main/chat/jobs'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { runVideo } from '../src/main/providers/gemini/video'
import { ProviderError } from '../src/main/providers/types'
import { isMp4 } from '../src/main/media/video-info'
import { createFetcher, createStreamFetcher, type StreamFetcher } from '../src/main/net/http'
import {
  FAKE_GEMINI_KEY,
  fakeMp4,
  startFakeGemini,
  type FakeGemini
} from '../tools/fake-gemini/server'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, until as untilEvent } from './until'

let h: ChatHarness | undefined
let server: FakeGemini | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  h?.gemini.releaseVideo()
  await h?.close()
  h = undefined
  await server?.close()
  server = undefined
})

const replies = (ms: Message[]): Message[] => ms.filter((m) => m.role === 'assistant')
const tool = (m: Message | undefined): ReplyTool | undefined =>
  (m?.items ?? []).find((i): i is ReplyTool => i.type === 'tool' && i.name === 'create_video')
const clipOf = (m: Message | undefined): ReplyImage | undefined =>
  (m?.items ?? []).find((i): i is ReplyImage => i.type === 'image' && i.status === 'done')

const video = { duration: 4, resolution: '360p', aspectRatio: '16:9' }
const geminiDraft = (text: string) =>
  h!.draft(text, {
    chatModel: GEMINI_CHAT,
    imageModel: GEMINI_IMAGE,
    videoModel: GEMINI_VIDEO,
    video
  })
const videoPosts = () =>
  h!.gemini.bodies.filter(
    (b) => (b.response_format as { type?: string } | undefined)?.type === 'video'
  )
const videoJob = () => h!.jobs.all().find((j) => j.op === 'video')

async function until(sid: string, ok: (ms: Message[]) => boolean, timeout = 10_000) {
  // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
  await vi.waitFor(
    async () => {
      if (!ok(await h!.messages(sid))) throw new Error('not yet')
    },
    { timeout, interval: 20 }
  )
  return h!.messages(sid)
}

async function sendDirect(sid: string, text: string): Promise<void> {
  const user = await h!.chat.send(sid, { ...geminiDraft(text), mode: 'direct', directVideo: true })
  await until(sid, (ms) => ms.find((m) => m.id === user.id)?.status === 'waiting')
  await h!.chat.confirm(sid, user.id, null, true)
}

/** Stop is pressed while the clip's journal entry is being written. */
function stopWhileWritten(sid: string): void {
  const begin = h!.jobs.begin.bind(h!.jobs)
  vi.spyOn(h!.jobs, 'begin').mockImplementation(async (j) => {
    const rec = await begin(j)
    if (j.op === 'video') await h!.chat.stop(sid)
    return rec
  })
}

async function expectNothingSent(): Promise<void> {
  await untilEvent(
    "expect(['cancelled', 'failed']).toContain(videoJob()?.state ?? 'missing')",
    () => expect(['cancelled', 'failed']).toContain(videoJob()?.state ?? 'missing'),
    harnessChanged(h!)
  )
  // The clip's run is over: its lock is free and no reply is running, so
  // nothing more can be sent (not "a moment later").
  await untilEvent(
    'the clip’s run to end',
    () =>
      !h!.chat.videoBusy() &&
      ![...(h!.chat as unknown as { rts: Map<string, { live?: unknown }> }).rts.values()].some(
        (rt) => rt.live
      ),
    harnessChanged(h!)
  )
  expect(videoPosts()).toHaveLength(0)
  expect(videoJob()?.maybeCharged).toBeUndefined()
  expect(h!.spend.todayVideo().reserved).toBe(0)
  expect(h!.chat.videoBusy()).toBe(false)
}

describe('PR #28 review (Codex, 9870edc)', () => {
  it('P1: Stop while a Direct clip is written down: no POST, not charged', async () => {
    h = await chatHarness('r5-direct-stop')
    const s = h.chat.createSession()
    stopWhileWritten(s.id)
    await sendDirect(s.id, 'a paper boat')
    await expectNothingSent()
  })

  it('P1: Stop while a create_video is written down: no POST, not charged', async () => {
    h = await chatHarness('r5-tool-stop')
    const s = h.chat.createSession()
    await h.chat.send(s.id, geminiDraft('make a short video of a fox'))
    const ms = await until(s.id, (m) => tool(replies(m).at(-1))?.status === 'waiting')
    const a = replies(ms).at(-1)!
    stopWhileWritten(s.id)
    await h.chat.confirm(s.id, a.id, tool(a)!.key, true)
    await expectNothingSent()
  })

  it('P1: the journal write for Google’s id fails: the stream goes on, the clip is saved and counted', async () => {
    h = await chatHarness('r5-attach-fail')
    const journal = h.jobs as unknown as { write: (j: JobRecord, sync: boolean) => Promise<void> }
    const write = journal.write.bind(h.jobs)
    let failOnce = true
    vi.spyOn(journal, 'write').mockImplementation(async (j, sync) => {
      if (failOnce && j.op === 'video' && j.state === 'running') {
        failOnce = false
        throw new Error('the disk stopped')
      }
      return write(j, sync)
    })
    const s = h.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => !!clipOf(replies(m)[0]))
    expect(h.db.assets.get(clipOf(replies(ms)[0])!.assetId!)?.media).toBe('video')
    expect(failOnce).toBe(false)
    await untilEvent(
      "expect(videoJob()?.state).toBe('done')",
      () => expect(videoJob()?.state).toBe('done'),
      harnessChanged(h!)
    )
    expect(h.spend.budgets().find((b) => b.scope === 'video')!.spentUsd).toBeGreaterThan(0)
  })

  it('P2: Stop while the key is read: nothing left the PC, not charged', async () => {
    server = await startFakeGemini()
    const stop = new AbortController()
    const client = new GeminiClient({
      base: server.base,
      fetcher: createFetcher(),
      streamFetcher: createStreamFetcher(),
      getKey: async () => {
        stop.abort()
        return FAKE_GEMINI_KEY
      }
    })
    const err = await runVideo(
      client,
      {
        model: 'gemini-omni-1.2-flash',
        prompt: 'a paper boat',
        options: { duration: 4, resolution: '360p', aspectRatio: '16:9', extras: {} },
        inputs: []
      },
      { signal: stop.signal, onJob: async () => undefined },
      { idleMs: 5_000 }
    ).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ProviderError)
    expect((err as ProviderError).charged).toBe('no')
    expect(server.calls).toHaveLength(0)
  })

  it(
    'P2: the request timeout covers an HTTP error body that stalls',
    { timeout: 3_000 },
    async () => {
      const stalled: StreamFetcher = async () => ({
        ok: false,
        status: 500,
        header: () => null,
        // Never ends.
        body: new ReadableStream<Uint8Array>({ pull: () => new Promise(() => undefined) })
      })
      const client = new GeminiClient({
        base: 'https://generativelanguage.googleapis.com/v1beta',
        fetcher: createFetcher(),
        streamFetcher: stalled,
        getKey: async () => FAKE_GEMINI_KEY
      })
      const err = await client
        .stream('/interactions', { body: {}, timeoutMs: 50 })
        .catch((e: unknown) => e)
      expect(err).toBeInstanceOf(ProviderError)
      expect((err as ProviderError).charged).toBe('no')
    }
  )

  it('P2: a write that fails before sending leaves nothing "submitting" (backup and import aren’t blocked)', async () => {
    h = await chatHarness('r5-begin-fail')
    vi.spyOn(
      h.jobs as unknown as { write: (...a: unknown[]) => Promise<void> },
      'write'
    ).mockRejectedValueOnce(new Error('disk full'))
    await expect(
      h.jobs.begin({
        sessionId: 's',
        messageId: 'm',
        key: 'k',
        op: 'video',
        provider: 'google',
        model: 'gemini-omni-1.2-flash'
      })
    ).rejects.toThrow('disk full')
    expect(h.jobs.active()).toHaveLength(0)
  })

  it('P2: an extended-size mdat counts its 16-byte header: an empty one isn’t media', () => {
    const ftyp = fakeMp4('x').subarray(0, 24)
    const mdat = (hex: string) => Buffer.concat([ftyp, Buffer.from(hex, 'hex')])
    expect(isMp4(mdat('000000016d6461740000000000000010'))).toBe(false)
    expect(isMp4(mdat('000000016d646174000000000000001100'))).toBe(true)
  })
})
