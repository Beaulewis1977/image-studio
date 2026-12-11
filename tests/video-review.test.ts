// Codex's review of PR #28 (head 0e6ac89), one test per fix, with the real
// chat service against the fake servers: one clip at a time, the bound
// everywhere, no "May charge again" for video, holds kept for the month, the
// delete at Google only after a checked save, the stale approval after a
// restart, clips in context, the video key, image actions, the gallery
// record. Fake servers and temp folders only: no real API is called and
// nothing is charged.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { LOST_AT_CLOSE } from '../src/main/chat/clips'
import { buildContext } from '../src/main/chat/context'
import { VIDEO_NO_RETRY } from '../src/main/chat/service'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  OPENAI_IMAGE,
  type ChatHarness
} from './chat-harness'
import { photo } from './edit-fixtures'
import { harnessChanged, until as untilEvent } from './until'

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

/** A message that waits for your OK: OK it on the PC. */
async function okMessage(sid: string, id: string): Promise<void> {
  await until(sid, (ms) => ms.find((m) => m.id === id)?.status === 'waiting')
  await h!.chat.confirm(sid, id, null, true)
}

/** Send a Direct clip and OK it on the PC. */
async function sendDirect(sid: string, text: string): Promise<Message> {
  const user = await h!.chat.send(sid, directDraft(text))
  await okMessage(sid, user.id)
  return user
}

/** A reply's create_video card that waits for your OK: OK it. */
async function okClip(sid: string): Promise<Message> {
  const ms = await until(sid, (m) => tool(replies(m).at(-1))?.status === 'waiting')
  const a = replies(ms).at(-1)!
  await h!.chat.confirm(sid, a.id, tool(a)!.key, true)
  return a
}

describe('one clip at a time (P1 #2)', () => {
  it('a second Direct clip and a create_video are refused while one is being made', async () => {
    h = await chatHarness('review-one-clip')
    h.gemini.holdVideo()
    const a = h.chat.createSession()
    await sendDirect(a.id, 'a paper boat')
    await until(a.id, (m) => !!tool(replies(m)[0], 'create_video')?.detached)
    // Another chat, Direct: refused, nothing sent, not charged.
    const b = h.chat.createSession()
    await sendDirect(b.id, 'a red kite')
    const mb = await until(b.id, (m) => replies(m)[0]?.status === 'failed')
    expect(replies(mb)[0].error?.title).toBe('A video is already being made')
    // Only that, and that nothing was sent (nothing is checked again later).
    expect(replies(mb)[0].error?.message).toBe('Nothing was sent.')
    expect(replies(mb)[0].charged).toBe('no')
    // A chat's create_video: refused before it asks.
    const c = h.chat.createSession()
    await h.chat.send(c.id, geminiDraft('make a short video of a fox'))
    const mc = await h.idle(c.id)
    const card = tool(replies(mc).at(-1))!
    expect(card.status).toBe('refused')
    expect(card.note).toMatch(/already being made/)
    expect(videoPosts()).toHaveLength(1)
    // The first finishes; then a new one can go.
    h.gemini.releaseVideo()
    await until(a.id, (m) => !!clipOf(replies(m)[0]))
    await untilEvent(
      "expect(h!.jobs.all().every((j) => j.op !== 'video' || j.state === 'done')).toBe(true)",
      () => expect(h!.jobs.all().every((j) => j.op !== 'video' || j.state === 'done')).toBe(true),
      harnessChanged(h!)
    )
    const d = h.chat.createSession()
    await sendDirect(d.id, 'a green kite')
    await until(d.id, (m) => !!clipOf(replies(m)[0]))
    expect(videoPosts()).toHaveLength(2)
  })
})

describe('the bound everywhere (P1 #2, P2 daily cap)', () => {
  it('a Direct clip is checked at its bound (the overall budget too), and held as video from the start', async () => {
    h = await chatHarness('review-bound', {
      spending: { overall: { enabled: true, usd: 0.3, hardStop: true } }
    })
    const s = h.chat.createSession()
    const est = await h.chat.estimate(s.id, directDraft('a paper boat'))
    // About $0.09 (under the $0.30 budget), at most about $0.60 (over it).
    expect(est.cost.usd).toBeLessThan(0.3)
    expect(est.video!.boundUsd).toBeGreaterThan(0.3)
    expect(est.confirm?.items).toContain('budget:overall')
    const reserve = vi.spyOn(h.spend, 'reserve')
    await sendDirect(s.id, 'a paper boat')
    await until(s.id, (m) => !!clipOf(replies(m)[0]))
    const asst = replies(await h.messages(s.id))[0]
    // The reply's first hold: the bound, as video (never against the daily cap).
    const first = reserve.mock.calls.find((c) => c[0] === asst.id)!
    expect(first[1]).toBeCloseTo(est.video!.boundUsd, 6)
    expect(first[3]).toBe(true)
  })
})

describe('no "May charge again" for video (P1 #1)', () => {
  it('a Direct clip whose id never came may have been charged: its hold stays, and it’s never sent again', async () => {
    h = await chatHarness('review-cutoff')
    h.geminiKey.value = h.geminiKey.value.replace('-ok-', '-cutoff-')
    const s = h.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => replies(m)[0]?.status === 'failed')
    const a = replies(ms)[0]
    expect(a.charged).toBe('maybe')
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'video')!
    expect(h.jobs.get(job.id)?.maybeCharged).toBe(true)
    expect(h.spend.todayVideo().reserved).toBeGreaterThan(0.3)
    // Retry sends nothing, from the PC or the phone (a new message asks again).
    await expect(h.chat.retry(s.id, a.id)).rejects.toThrow(VIDEO_NO_RETRY)
    await expect(h.chat.retry(s.id, a.id, 'phone')).rejects.toThrow(VIDEO_NO_RETRY)
    expect((await h.messages(s.id)).find((m) => m.id === a.id)?.confirm).toBeUndefined()
    expect(videoPosts()).toHaveLength(1)
  })
})

describe('a clip whose chat is gone, or that isn’t a real MP4 (round 1 P1 #4, #5)', () => {
  it('a chat put in the Trash mid-clip: the clip is still saved to the library and counted once', async () => {
    h = await chatHarness('review-trash')
    h.gemini.holdVideo()
    const s = h.chat.createSession()
    await h.chat.send(s.id, geminiDraft('make a short video of a paper boat'))
    const a = await okClip(s.id)
    await until(s.id, (m) => !!tool(replies(m)[0])?.detached)
    await h.idle(s.id)
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'video')!
    // To the Trash, as the Trash does it: stopped, then out of the chats.
    await h.chat.stopAll(s.id)
    h.db.sessions.remove(s.id)
    h.gemini.releaseVideo()
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(() => expect(h!.jobs.get(job.id)?.state).toBe('done'), { timeout: 10_000 })
    const clip = h.db.assets.list().find((x) => x.media === 'video')!
    // In the library with no chat or project, its prompt, options and price.
    expect(clip).toMatchObject({
      sessionId: null,
      mime: 'video/mp4',
      prompt: job.prompt,
      options: video
    })
    expect(clip.cost?.usd).toBeGreaterThan(0)
    expect(h.spend.hasCounted(job.id)).toBe(true)
    expect(h.gemini.calls.some((c) => c.method === 'DELETE')).toBe(false)
  })

  it('a clip that isn’t a real MP4 isn’t saved; it was paid for, so its cost counts', async () => {
    h = await chatHarness('review-bad-mp4')
    h.geminiKey.value = h.geminiKey.value.replace('-ok-', '-badclip-')
    const s = h.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => tool(replies(m)[0])?.status === 'failed')
    const a = replies(ms)[0]
    expect(tool(a)!.note).toMatch(/couldn’t be saved/)
    expect(clipOf(a)).toBeUndefined()
    expect(h.db.assets.list().some((x) => x.media === 'video')).toBe(false)
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'video')!
    await untilEvent(
      "expect(h!.jobs.get(job.id)?.state).toBe('done')",
      () => expect(h!.jobs.get(job.id)?.state).toBe('done'),
      harnessChanged(h!)
    )
    expect(h.spend.hasCounted(job.id)).toBe(true)
  })
})

describe('the saved clip’s gallery record (P2)', () => {
  it('a Direct clip keeps its length, resolution, aspect ratio and actual price', async () => {
    h = await chatHarness('review-record')
    const s = h.chat.createSession()
    await sendDirect(s.id, 'a paper boat')
    const ms = await until(s.id, (m) => !!clipOf(replies(m)[0]))
    const a = replies(ms)[0]
    const asset = h.db.assets.get(clipOf(a)!.assetId!)!
    expect(asset.options).toEqual(video)
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'video')!
    await untilEvent(
      "expect(h!.jobs.get(job.id)?.state).toBe('done')",
      () => expect(h!.jobs.get(job.id)?.state).toBe('done'),
      harnessChanged(h!)
    )
    expect(asset.cost?.usd).toBeCloseTo(h.jobs.get(job.id)!.settle!.cost.usd, 8)
    expect(asset.costUsd).toBeGreaterThan(0)
  })
})

describe('after a restart (P2)', () => {
  it('a reply that waited for a Next step OK is interrupted (Retry asks again); its clip is lost', async () => {
    h = await chatHarness('review-stale', { spending: { askAboveUsd: 0 } })
    h.gemini.holdVideo()
    const s = h.chat.createSession()
    const user = await h.chat.send(s.id, geminiDraft('make a short video of a paper boat'))
    await okMessage(s.id, user.id)
    await okClip(s.id)
    await until(s.id, (m) => tool(replies(m)[0], 'next_step')?.status === 'waiting')
    await h.restart()
    const after = replies(await h.messages(s.id))[0]
    expect(after.status).toBe('interrupted')
    expect(tool(after, 'next_step')).toMatchObject({ status: 'cancelled' })
    expect(tool(after, 'next_step')?.confirm).toBeUndefined()
    // The clip was being made when the app closed: it's lost (may have been charged).
    h.gemini.releaseVideo()
    await h.chat.recover()
    const ms = await until(s.id, (m) => tool(replies(m)[0])?.note === LOST_AT_CLOSE)
    expect(clipOf(replies(ms)[0])).toBeUndefined()
  })
})

describe('clips in a chat’s context (P2)', () => {
  it('a saved clip goes to the chat model as a short note, never as an image', () => {
    const messages = [
      {
        id: 'u',
        sessionId: 's',
        role: 'user',
        createdAt: 1,
        updatedAt: 1,
        status: 'done',
        text: 'make a video of a boat'
      },
      {
        id: 'a',
        sessionId: 's',
        role: 'assistant',
        createdAt: 2,
        updatedAt: 2,
        status: 'done',
        text: 'Here it is.',
        replyTo: 'u',
        items: [
          {
            type: 'image',
            key: 'fc1#0',
            at: 0,
            status: 'done',
            assetId: 'clip',
            callId: 'fc1',
            prompt: 'a paper boat'
          },
          { type: 'image', key: 'fc2#0', at: 0, status: 'done', assetId: 'pic', callId: 'fc2' }
        ]
      }
    ] as Message[]
    const loader = {
      bytesOf: async () => null,
      mimeOf: (id: string) => (id === 'clip' ? 'video/mp4' : 'image/png')
    }
    const asst = buildContext(messages, 'a', loader).find((c) => c.role === 'assistant')!
    expect(asst.images.map((i) => i.assetId)).toEqual(['pic'])
    expect(asst.images.every((i) => !i.mime.startsWith('video/'))).toBe(true)
    expect(asst.text).toBe('Here it is.\n\n[video clip img_1: a paper boat]')
  })
})

describe('Direct video’s key and image actions (P2)', () => {
  it('Direct video checks the video model’s provider key, not the image model’s', async () => {
    h = await chatHarness('review-key')
    const s = h.chat.createSession()
    const both = { ...directDraft('a paper boat'), imageModel: OPENAI_IMAGE }
    // No OpenAI key, Gemini's there: the clip can be made.
    const noOpenAi = vi.spyOn(h.openai, 'hasKey').mockReturnValue(false)
    await expect(h.chat.send(s.id, both)).resolves.toBeTruthy()
    noOpenAi.mockRestore()
    // No Gemini key: asked for that one.
    h.geminiKey.value = ''
    await expect(h.chat.send(h.chat.createSession().id, both)).rejects.toThrow(/Add a Google.* key/)
  })

  it('Variations, Regenerate and Remove background never make a clip, even with Direct video on', async () => {
    h = await chatHarness('review-actions')
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(64, 48), 'p.png')).asset
    // A prompt to repeat (Regenerate).
    h.db.assets.put({ ...h.db.assets.get(up.id)!, prompt: 'a paper boat' })
    const base = {
      ...h.chat.defaults(s.id),
      mode: 'direct' as const,
      directVideo: true,
      videoModel: GEMINI_VIDEO
    }
    for (const kind of ['variation', 'regenerate', 'background'] as const) {
      const d = await h.chat.actionDraft(base, { kind, sourceId: up.id })
      expect(d.directVideo).toBe(false)
      expect((await h.chat.estimate(s.id, d)).video).toBeUndefined()
    }
  })
})
