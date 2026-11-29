// Codex's round-2 review of PR #28 (on 21d28e7), one test per rule, with the
// real chat service against the fake servers:
//   1. the app never deletes anything at Google;
//   2. only the clip runner ends a video job (a restart with its chat gone,
//      a Retry of an interrupted reply);
//   3. any end frees the one-clip lock (checks timed out, a journal write
//      that failed before sending), with "Check again" (GET only);
//   4. the whole gate again at the clip's bound right before its money is held;
//   5. a clip with no usage reported counts its bound;
//   6. a stream over the size limit after the id is checked by GET instead.
// Fake servers and temp folders only: no real API is called, nothing is charged.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { LIMITS_CHANGED } from '../src/main/chat/service'
import { DEFAULT_PROVIDER_SPENDING, DEFAULT_SETTINGS } from '../src/shared/types'
import { runVideo, type VideoTiming } from '../src/main/providers/gemini/video'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { createFetcher, createStreamFetcher } from '../src/main/net/http'
import { FAKE_GEMINI_KEY, startFakeGemini, type FakeGemini } from '../tools/fake-gemini/server'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  type ChatHarness,
  type HarnessExtras,
  type HarnessSettings
} from './chat-harness'

let h: ChatHarness | undefined
let server: FakeGemini | undefined
afterEach(async () => {
  h?.gemini.releaseVideo()
  await h?.close()
  h = undefined
  await server?.close()
  server = undefined
})

const replies = (ms: Message[]): Message[] => ms.filter((m) => m.role === 'assistant')
const tool = (m: Message | undefined, name = 'create_video'): ReplyTool | undefined =>
  (m?.items ?? []).find((i): i is ReplyTool => i.type === 'tool' && i.name === name)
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
const directDraft = (text: string) => ({
  ...geminiDraft(text),
  mode: 'direct' as const,
  directVideo: true
})
const videoPosts = () =>
  h!.gemini.bodies.filter(
    (b) => (b.response_format as { type?: string } | undefined)?.type === 'video'
  )
const deletes = () => h!.gemini.calls.filter((c) => c.method === 'DELETE')

async function harness(name: string, patch: HarnessSettings = {}, extras: HarnessExtras = {}) {
  h = await chatHarness(name, patch, extras)
  return h
}

async function until(sid: string, ok: (ms: Message[]) => boolean, timeout = 10_000) {
  await vi.waitFor(
    async () => {
      if (!ok(await h!.messages(sid))) throw new Error('not yet')
    },
    { timeout, interval: 20 }
  )
  return h!.messages(sid)
}

async function okMessage(sid: string, id: string): Promise<void> {
  await until(sid, (ms) => ms.find((m) => m.id === id)?.status === 'waiting')
  await h!.chat.confirm(sid, id, null, true)
}

async function sendDirect(sid: string, text: string): Promise<Message> {
  const user = await h!.chat.send(sid, directDraft(text))
  await okMessage(sid, user.id)
  return user
}

async function okClip(sid: string): Promise<Message> {
  const ms = await until(sid, (m) => tool(replies(m).at(-1))?.status === 'waiting')
  const a = replies(ms).at(-1)!
  await h!.chat.confirm(sid, a.id, tool(a)!.key, true)
  return a
}

const videoJob = (messageId: string) => h!.jobs.forMessage(messageId).find((j) => j.op === 'video')!

describe('rule 1: nothing is ever deleted at Google', () => {
  it('a clip saved, and after a restart: no DELETE is ever sent', async () => {
    await harness('r2-no-delete')
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => !!clipOf(replies(m)[0]))
    const job = videoJob(replies(ms)[0].id)
    await vi.waitFor(() => expect(h!.jobs.get(job.id)?.state).toBe('done'))
    await h!.restart()
    await h!.chat.recover()
    await new Promise((r) => setTimeout(r, 100))
    expect(deletes()).toHaveLength(0)
    expect(h!.gemini.videos.get(job.handle!.id)).toBeTruthy()
  })
})

describe('rule 2: only the clip runner ends a video job', () => {
  it('its chat gone (in the Trash) before a restart: the clip is still fetched and saved to the library', async () => {
    await harness('r2-gone-restart')
    h!.gemini.holdVideo()
    const s = h!.chat.createSession()
    await h!.chat.send(s.id, geminiDraft('make a short video of a paper boat'))
    const a = await okClip(s.id)
    await until(s.id, (m) => !!tool(replies(m)[0])?.detached)
    await h!.idle(s.id)
    const job = videoJob(a.id)
    await h!.restart({
      before: async () => {
        h!.db.sessions.remove(s.id)
        await h!.db.flush()
      }
    })
    h!.gemini.releaseVideo()
    await h!.chat.recover()
    await vi.waitFor(() => expect(h!.jobs.get(job.id)?.state).toBe('done'), { timeout: 10_000 })
    const clip = h!.db.assets.list().find((x) => x.media === 'video')!
    expect(clip).toMatchObject({ sessionId: null, mime: 'video/mp4', prompt: job.prompt })
    expect(h!.spend.hasCounted(job.id)).toBe(true)
    expect(videoPosts()).toHaveLength(1)
  })

  it('Retry of an interrupted reply hands its clip to the clip runner and asks again for the reply', async () => {
    await harness('r2-retry', { spending: { askAboveUsd: 0 } })
    h!.gemini.holdVideo()
    const s = h!.chat.createSession()
    const user = await h!.chat.send(s.id, geminiDraft('make a short video of a paper boat'))
    await okMessage(s.id, user.id)
    const a = await okClip(s.id)
    await until(s.id, (m) => tool(replies(m)[0], 'next_step')?.status === 'waiting')
    await h!.restart()
    // No recover(): the Retry is what finds the clip.
    expect(replies(await h!.messages(s.id))[0].status).toBe('interrupted')
    h!.gemini.releaseVideo()
    await h!.chat.retry(s.id, a.id)
    // The reply's Retry asks again (it isn't swallowed by the clip)...
    const ms = await until(s.id, (m) => !!m.find((x) => x.id === a.id)?.confirm)
    expect(ms.find((x) => x.id === a.id)?.confirm?.items).toContain('over-limit')
    // ...and the clip is saved by the clip runner (one POST).
    await until(s.id, (m) => !!clipOf(m.find((x) => x.id === a.id)))
    await vi.waitFor(() => expect(h!.jobs.get(videoJob(a.id).id)?.state).toBe('done'))
    expect(videoPosts()).toHaveLength(1)
  })
})

describe('rule 3: any end frees the one-clip lock', () => {
  it('checks that timed out: ended (hold kept for the month), the next clip can go, and Check again saves it', async () => {
    await harness(
      'r2-timeout',
      {},
      { videoTiming: { pollMs: 10, deadlineMs: 150, idleMs: 10_000 } }
    )
    h!.gemini.holdVideo()
    h!.geminiKey.value = h!.geminiKey.value.replace('-ok-', '-drop-')
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => tool(replies(m)[0])?.status === 'failed')
    const a = replies(ms)[0]
    const card = tool(a)!
    expect(card.checkAgain).toBe(true)
    expect(card.error?.title).toMatch(/not finished/i)
    const job = videoJob(a.id)
    expect(h!.jobs.get(job.id)).toMatchObject({ state: 'failed', maybeCharged: true })
    const held = h!.spend.todayVideo().reserved
    expect(held).toBeGreaterThan(0.3)
    // The lock is free: another clip goes (and is made).
    h!.geminiKey.value = h!.geminiKey.value.replace('-drop-', '-ok-')
    h!.gemini.releaseVideo()
    const b = h!.chat.createSession()
    await sendDirect(b.id, 'a red kite')
    await until(b.id, (m) => !!clipOf(replies(m)[0]))
    expect(videoPosts()).toHaveLength(2)
    // Check again: GET only, saved, and its real cost counts instead of the hold.
    expect(await h!.chat.checkClip(s.id, a.id, card.key)).toBe(true)
    await until(s.id, (m) => !!clipOf(replies(m)[0]))
    await vi.waitFor(() => expect(h!.jobs.get(job.id)?.state).toBe('done'))
    expect(h!.spend.hasCounted(job.id)).toBe(true)
    expect(h!.jobs.get(job.id)?.maybeCharged).toBeUndefined()
    expect(videoPosts()).toHaveLength(2)
  })

  it('a journal write that fails before sending: nothing sent, not charged, and the lock is free', async () => {
    await harness('r2-write-fail')
    const s = h!.chat.createSession()
    const write = vi
      .spyOn(h!.jobs as unknown as { write: (...a: unknown[]) => Promise<void> }, 'write')
      .mockRejectedValueOnce(new Error('disk full'))
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => replies(m)[0]?.status === 'failed')
    write.mockRestore()
    expect(replies(ms)[0].charged).toBe('no')
    expect(videoPosts()).toHaveLength(0)
    const b = h!.chat.createSession()
    await sendDirect(b.id, 'a red kite')
    await until(b.id, (m) => !!clipOf(replies(m)[0]))
    expect(videoPosts()).toHaveLength(1)
  })
})

describe('rule 4: the gate again at the bound, right before the money is held', () => {
  it('a budget lowered after your OK: nothing held or sent, "Your limits changed"', async () => {
    await harness('r2-limits')
    const s = h!.chat.createSession()
    // Lowered right when the reply starts (after your OK, before the clip is sent).
    const reserve = h!.spend.reserve.bind(h!.spend)
    vi.spyOn(h!.spend, 'reserve').mockImplementation((key, usd, by, isVideo) => {
      if (isVideo) h!.settings.spending.overall = { enabled: true, usd: 0.05, hardStop: true }
      reserve(key, usd, by, isVideo)
    })
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => replies(m)[0]?.status === 'failed')
    expect(replies(ms)[0].error?.title).toBe(LIMITS_CHANGED)
    expect(replies(ms)[0].charged).toBe('no')
    expect(videoPosts()).toHaveLength(0)
  })
})

describe('rule 5: a clip with no usage reported counts its bound', () => {
  it('in the Google, overall and video budgets (never $0)', async () => {
    const budget = { enabled: true, usd: 50, hardStop: false }
    await harness('r2-no-usage', {
      spending: {
        overall: budget,
        providers: {
          ...DEFAULT_SETTINGS.spending.providers,
          google: {
            ...DEFAULT_PROVIDER_SPENDING,
            budget,
            credit: { ...DEFAULT_PROVIDER_SPENDING.credit, enabled: true, monthlyUsd: 1_000_000 }
          }
        }
      }
    })
    h!.geminiKey.value = h!.geminiKey.value.replace('-ok-', '-nousage-')
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => !!clipOf(replies(m)[0]))
    const job = videoJob(replies(ms)[0].id)
    await vi.waitFor(() => expect(h!.jobs.get(job.id)?.state).toBe('done'))
    const bound = job.hold!
    expect(bound).toBeGreaterThan(0.3)
    const spent = (scope: string) => h!.spend.budgets().find((b) => b.scope === scope)!.spentUsd
    expect(spent('video')).toBeCloseTo(bound, 6)
    expect(spent('overall')).toBeCloseTo(bound, 6)
    expect(spent('google')).toBeCloseTo(bound, 6)
  })
})

describe('rule 6: a stream over the limit after the id is checked by GET instead', () => {
  it('the clip still comes back (one POST), under the same limit', async () => {
    server = await startFakeGemini({ scenario: 'fatstream' })
    const client = new GeminiClient({
      base: server.base,
      fetcher: createFetcher(),
      streamFetcher: createStreamFetcher(),
      getKey: async () => FAKE_GEMINI_KEY
    })
    const timing: VideoTiming = {
      pollMs: 5,
      deadlineMs: 5_000,
      idleMs: 5_000,
      maxAnswerBytes: 64 * 1024
    }
    let id = ''
    const out = await runVideo(
      client,
      {
        model: GEMINI_VIDEO.model,
        prompt: 'a paper boat',
        options: { duration: 4, resolution: '360p', aspectRatio: '16:9', extras: {} },
        inputs: []
      },
      { signal: new AbortController().signal, onJob: async (x) => void (id = x.id) },
      timing
    )
    expect(id).toMatch(/^v1_omni/)
    expect(out.results[0].kind).toBe('bytes')
    expect(server.calls.filter((c) => c.method === 'POST')).toHaveLength(1)
    expect(server.calls.some((c) => c.method === 'GET' && c.path.includes(id))).toBe(true)
  })
})
