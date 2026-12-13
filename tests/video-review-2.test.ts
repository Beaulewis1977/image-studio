// Codex's round-3 review of PR #28 (on 1c485bb): the simple design for video,
// one test per rule, with the real chat service against the fake servers:
//   1. store: false: nothing is stored at Google or checked by id;
//   2. a clip is one streamed request: a stream that ends without a clip once
//      Google has it is "may have been charged" (held to the month's end);
//      an error before the stream starts isn't charged;
//   3. at the next start an unfinished clip is lost, never sent or checked;
//   4. the one-clip lock is in memory only and freed however the stream ends;
//   5. the final gate at the bound is the last step before the POST;
//   6. quitting while a clip is being made asks first;
//   7. a saved clip passes the stricter MP4 check, and a library write that
//      fails keeps it through the pending-asset path.
// Also kept from round 2: a clip with no usage reported counts its bound; a
// journal write that fails before sending frees the lock.
// Fake servers and temp folders only: no real API is called, nothing is charged.

import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { DEFAULT_PROVIDER_SPENDING, DEFAULT_SETTINGS } from '../src/shared/types'
import { LIMITS_CHANGED } from '../src/main/chat/service'
import { LOST_AT_CLOSE } from '../src/main/chat/clips'
import { VIDEO_QUIT_MESSAGE, VideoQuitGuard } from '../src/main/quit'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  type ChatHarness,
  type HarnessSettings
} from './chat-harness'
import { harnessChanged, inFlight, until as untilEvent } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  h?.gemini.releaseVideo()
  await h?.close()
  h = undefined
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
/** Anything sent to Google about one interaction (GET or DELETE by id). */
const byId = () => h!.gemini.calls.filter((c) => c.path.startsWith('/v1beta/interactions/'))
const scenario = (name: string) =>
  (h!.geminiKey.value = h!.geminiKey.value.replace(/^(sk-fake-gemini-)[a-z]+-/, `$1${name}-`))

async function harness(name: string, patch: HarnessSettings = {}) {
  h = await chatHarness(name, patch)
  return h
}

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

async function sendDirect(sid: string, text: string): Promise<Message> {
  const user = await h!.chat.send(sid, directDraft(text))
  await until(sid, (ms) => ms.find((m) => m.id === user.id)?.status === 'waiting')
  await h!.chat.confirm(sid, user.id, null, true)
  return user
}

const videoJob = (messageId: string) => h!.jobs.forMessage(messageId).find((j) => j.op === 'video')!

describe('rules 1 and 2: one streamed request, store: false', () => {
  it('a stream that ends after Google has it: over, may have been charged, held to the month’s end, never checked or sent again', async () => {
    await harness('r3-drop')
    scenario('drop')
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => tool(replies(m)[0])?.status === 'failed')
    const job = videoJob(replies(ms)[0].id)
    expect(h!.jobs.get(job.id)).toMatchObject({ state: 'failed', maybeCharged: true })
    expect(h!.spend.todayVideo().reserved).toBeGreaterThan(0.3)
    expect(videoPosts()[0]).toMatchObject({ store: false, stream: true })
    // The clip's stream is over (its lock is free): nothing is checked or sent after it.
    await untilEvent('the clip’s stream to end', () => !h!.chat.videoBusy(), harnessChanged(h!))
    expect(byId()).toHaveLength(0)
    expect(videoPosts()).toHaveLength(1)
  })

  it('an error answered before the stream starts isn’t charged (nothing held)', async () => {
    await harness('r3-402')
    scenario('payment')
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => replies(m)[0]?.status === 'failed')
    expect(replies(ms)[0].charged).toBe('no')
    const job = videoJob(replies(ms)[0].id)
    expect(h!.jobs.get(job.id)?.maybeCharged).toBeUndefined()
    expect(h!.spend.todayVideo().reserved).toBe(0)
  })
})

describe('rule 3: at the next start, an unfinished clip is lost', () => {
  it('marked "may have been charged" (held to the month’s end), never sent again or checked', async () => {
    await harness('r3-restart')
    h!.gemini.holdVideo()
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const a = replies(await until(s.id, (m) => !!tool(replies(m)[0])?.detached))[0]
    const job = videoJob(a.id)
    await h!.restart()
    h!.gemini.releaseVideo()
    await h!.chat.recover()
    await untilEvent(
      "expect(h!.jobs.get(job.id)).toMatchObject({ state: 'failed', maybeCharged: true })",
      () => expect(h!.jobs.get(job.id)).toMatchObject({ state: 'failed', maybeCharged: true }),
      harnessChanged(h!)
    )
    expect(tool(replies(await h!.messages(s.id))[0])?.note).toBe(LOST_AT_CLOSE)
    expect(h!.spend.todayVideo().reserved).toBeGreaterThan(0.3)
    expect(byId()).toHaveLength(0)
    expect(videoPosts()).toHaveLength(1)
  })
})

describe('rule 4: the one-clip lock is in memory only, freed however the stream ends', () => {
  it('a clip left open in the journal (the app closed) doesn’t hold it after a restart', async () => {
    await harness('r3-lock-memory')
    h!.gemini.holdVideo()
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    await until(s.id, (m) => !!tool(replies(m)[0])?.detached)
    await h!.restart()
    h!.gemini.releaseVideo()
    // Before anything is recovered: a new clip goes.
    const b = h!.chat.createSession()
    await sendDirect(b.id, 'a red kite')
    await until(b.id, (m) => !!clipOf(replies(m)[0]))
    expect(videoPosts()).toHaveLength(2)
  })

  it('a stream that ends without its clip frees it at once', async () => {
    await harness('r3-lock-free')
    scenario('drop')
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    await until(s.id, (m) => tool(replies(m)[0])?.status === 'failed')
    expect(h!.chat.videoBusy()).toBe(false)
    scenario('ok')
    const b = h!.chat.createSession()
    await sendDirect(b.id, 'a red kite')
    await until(b.id, (m) => !!clipOf(replies(m)[0]))
  })

  it('a journal write that fails before sending: nothing sent, not charged, and the lock is free', async () => {
    await harness('r3-write-fail')
    const s = h!.chat.createSession()
    const write = vi
      .spyOn(h!.jobs as unknown as { write: (...a: unknown[]) => Promise<void> }, 'write')
      .mockRejectedValueOnce(new Error('disk full'))
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => replies(m)[0]?.status === 'failed')
    write.mockRestore()
    expect(replies(ms)[0].charged).toBe('no')
    expect(videoPosts()).toHaveLength(0)
    expect(h!.chat.videoBusy()).toBe(false)
  })
})

describe('rule 5: the final gate at the bound is the last step before the POST', () => {
  it('a budget lowered after the clip is written down: nothing held or sent, "Your limits changed"', async () => {
    await harness('r3-limits')
    const s = h!.chat.createSession()
    const begin = h!.jobs.begin.bind(h!.jobs)
    vi.spyOn(h!.jobs, 'begin').mockImplementation(async (j) => {
      const rec = await begin(j)
      // Lowered once the clip's journal entry is written (after your OK).
      if (j.op === 'video')
        h!.settings.spending.overall = { enabled: true, usd: 0.05, hardStop: true }
      return rec
    })
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => replies(m)[0]?.status === 'failed')
    expect(replies(ms)[0].error?.title).toBe(LIMITS_CHANGED)
    expect(replies(ms)[0].charged).toBe('no')
    expect(videoPosts()).toHaveLength(0)
    expect(h!.spend.todayVideo().reserved).toBe(0)
    expect(h!.chat.videoBusy()).toBe(false)
  })
})

describe('rule 6: quitting while a clip is being made asks first', () => {
  it('asks while a clip is being made; quits only on a yes; never asks otherwise', async () => {
    let busy = true
    const asked: string[] = []
    let answer = false
    let quits = 0
    const stubs = { ask: async (m: string) => (asked.push(m), answer) }
    const guard = new VideoQuitGuard(
      () => busy,
      (m) => stubs.ask(m),
      () => quits++
    )
    // Each question counts as over once its answer has been taken (not a time).
    const asks = inFlight(stubs, 'ask')
    expect(guard.allow()).toBe(false)
    // A second quit while it asks doesn't ask twice.
    expect(guard.allow()).toBe(false)
    await asks.ended('the quit question to be answered (Keep)', 1)
    expect(asked).toEqual([VIDEO_QUIT_MESSAGE])
    expect(quits).toBe(0)
    answer = true
    expect(guard.allow()).toBe(false)
    await asks.ended('the second answer (Quit anyway)', 2)
    expect(quits).toBe(1)
    // Once you said yes, the quit goes on.
    expect(guard.allow()).toBe(true)
    busy = false
    expect(
      new VideoQuitGuard(
        () => busy,
        async () => false,
        () => quits++
      ).allow()
    ).toBe(true)
    expect(VIDEO_QUIT_MESSAGE).toBe(
      'A video is still being made. If you quit now it’s lost and may still be charged. Quit anyway?'
    )
  })

  it('the app says a clip is being made while its stream is open, and not after', async () => {
    await harness('r3-busy')
    h!.gemini.holdVideo()
    const s = h!.chat.createSession()
    expect(h!.chat.videoBusy()).toBe(false)
    await sendDirect(s.id, 'a paper boat')
    await until(s.id, (m) => !!tool(replies(m)[0])?.detached)
    expect(h!.chat.videoBusy()).toBe(true)
    h!.gemini.releaseVideo()
    await until(s.id, (m) => !!clipOf(replies(m)[0]))
    await untilEvent(
      'expect(h!.chat.videoBusy()).toBe(false)',
      () => expect(h!.chat.videoBusy()).toBe(false),
      harnessChanged(h!)
    )
  })
})

describe('rule 7: the saved clip', () => {
  it('a library folder that can’t be written: the clip waits in the data folder (as images do)', async () => {
    await harness('r3-library')
    await writeFile(h!.library, 'not a folder')
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => !!clipOf(replies(m)[0]))
    const img = clipOf(replies(ms)[0])!
    expect(img).toMatchObject({ waitingForLibrary: true })
    const asset = h!.db.assets.get(img.assetId!)!
    expect(asset).toMatchObject({ pending: true, media: 'video' })
    expect(asset.path.startsWith(join(h!.dataDir, 'pending'))).toBe(true)
  })
})

describe('kept from round 2: no usage reported counts the bound', () => {
  it('in the Google, overall and video budgets (never $0)', async () => {
    const budget = { enabled: true, usd: 50, hardStop: false }
    await harness('r3-no-usage', {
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
    scenario('nousage')
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => !!clipOf(replies(m)[0]))
    const job = videoJob(replies(ms)[0].id)
    await untilEvent(
      "expect(h!.jobs.get(job.id)?.state).toBe('done')",
      () => expect(h!.jobs.get(job.id)?.state).toBe('done'),
      harnessChanged(h!)
    )
    const bound = job.hold!
    expect(bound).toBeGreaterThan(0.3)
    const spent = (scope: string) => h!.spend.budgets().find((b) => b.scope === scope)!.spentUsd
    expect(spent('video')).toBeCloseTo(bound, 6)
    expect(spent('overall')).toBeCloseTo(bound, 6)
    expect(spent('google')).toBeCloseTo(bound, 6)
  })
})

describe('PR #28 review (Codex, 9658d90): money and the only copy', () => {
  it('a clip whose cost was written down but not closed before a restart is counted once, never held again (finding 2)', async () => {
    await harness('r4-restart-settled')
    const s = h!.chat.createSession()
    const end = h!.jobs.end.bind(h!.jobs)
    let failOnce = true
    vi.spyOn(h!.jobs, 'end').mockImplementation(async (id, ...rest) => {
      if (failOnce && h!.jobs.get(id)?.op === 'video') {
        failOnce = false
        throw new Error('the disk stopped')
      }
      return end(id, ...rest)
    })
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => !!clipOf(replies(m)[0]))
    const job = videoJob(replies(ms)[0].id)
    await untilEvent(
      'expect(h!.jobs.get(job.id)?.settle).toBeTruthy()',
      () => expect(h!.jobs.get(job.id)?.settle).toBeTruthy(),
      harnessChanged(h!)
    )
    const cost = h!.jobs.get(job.id)!.settle!.cost.usd
    await h!.restart()
    await h!.chat.recover()
    await untilEvent(
      "expect(h!.jobs.get(job.id)?.state).toBe('done')",
      () => expect(h!.jobs.get(job.id)?.state).toBe('done'),
      harnessChanged(h!)
    )
    const v = h!.spend.budgets().find((b) => b.scope === 'video')!
    expect(v.spentUsd).toBeCloseTo(cost, 6)
    expect(v.reservedUsd).toBe(0)
    expect(h!.jobs.get(job.id)?.maybeCharged).toBeUndefined()
    // The saved clip is left as it is.
    expect(clipOf(replies(await h!.messages(s.id))[0])).toBeTruthy()
  })

  it('a cost write that fails doesn’t stop the clip from being saved (finding 4)', async () => {
    await harness('r4-billing-write')
    const s = h!.chat.createSession()
    vi.spyOn(h!.jobs, 'settling').mockRejectedValueOnce(new Error('the disk stopped'))
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => !!clipOf(replies(m)[0]))
    expect(h!.db.assets.get(clipOf(replies(ms)[0])!.assetId!)?.media).toBe('video')
    // The lock is let go just after the clip is saved.
    await untilEvent(
      'expect(h!.chat.videoBusy()).toBe(false)',
      () => expect(h!.chat.videoBusy()).toBe(false),
      harnessChanged(h!)
    )
  })

  it('a chat put in the Trash while its clip is saved: the clip goes to the library alone (finding 5)', async () => {
    await harness('r4-trash-during-save')
    h!.gemini.holdVideo()
    const s = h!.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    await until(s.id, (m) => !!tool(replies(m)[0])?.detached)
    // The chat is there when the clip is back, and gone by the time it's saved.
    const real = h!.db.sessions.get.bind(h!.db.sessions)
    let looks = 0
    vi.spyOn(h!.db.sessions, 'get').mockImplementation((id) =>
      id === s.id && ++looks > 1 ? undefined : real(id)
    )
    h!.gemini.releaseVideo()
    await untilEvent(
      "expect(h!.db.assets.list().find((x) => x.media === 'video')).toMatchObject({ sessionId: null, mime: 'video/mp…",
      () =>
        expect(h!.db.assets.list().find((x) => x.media === 'video')).toMatchObject({
          sessionId: null,
          mime: 'video/mp4'
        }),
      harnessChanged(h!)
    )
  })
})
