// Videos through the chat (Phase 9b, approved 2026-11-28), with the real chat
// service against the fake servers: create_video from a Gemini or OpenAI
// chat, Direct video, the confirmation every clip needs, the clip finishing
// in its card while the chat goes on, Stop, a restart mid-clip, never paid
// twice, the delete at Google, the daily cap and the video budget. Fake
// servers only: no real API is called and nothing is charged.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyImage, ReplyTool } from '../src/shared/chat'
import { LOST_AT_CLOSE } from '../src/main/chat/clips'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  OPENAI_CHAT,
  OPENAI_IMAGE,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, recoverWork, until as untilEvent } from './until'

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

/** Wait for a reply's create_video card to wait for your OK, then OK it. */
async function okClip(sid: string): Promise<Message> {
  let a: Message | undefined
  // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
  await vi.waitFor(
    async () => {
      a = replies(await h!.messages(sid)).at(-1)
      if (tool(a)?.status !== 'waiting') throw new Error('not waiting yet')
    },
    { timeout: 10_000, interval: 20 }
  )
  await h!.chat.confirm(sid, a!.id, tool(a)!.key, true)
  return a!
}

/** Wait until something about the chat is true. */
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

const posts = () =>
  h!.gemini.calls.filter((c) => c.method === 'POST' && c.path === '/v1beta/interactions')
const videoPosts = () =>
  h!.gemini.bodies.filter(
    (b) => (b.response_format as { type?: string } | undefined)?.type === 'video'
  )

describe('create_video from a chat', () => {
  it('asks first (about the price and the most it can cost), then the clip finishes in its card while the chat goes on', async () => {
    h = await chatHarness('clip-chat')
    h.gemini.holdVideo()
    const s = h.chat.createSession()
    await h.chat.send(s.id, geminiDraft('make a short video of a paper boat'))
    let a: Message | undefined
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        a = replies(await h!.messages(s.id)).at(-1)
        if (tool(a)?.status !== 'waiting') throw new Error('not waiting')
      },
      { timeout: 10_000, interval: 20 }
    )
    const card = tool(a)!
    expect(card.confirm?.reason).toBe('video')
    // 4 s at 360p: 7,724 video tokens at $12/M (thinking left out of the estimate).
    expect(card.estimate!.usd).toBeCloseTo(4 * 1931 * 12e-6, 4)
    expect(card.confirm!.message).toMatch(/at most \$0\.6/)
    expect(videoPosts()).toHaveLength(0)
    await h.chat.confirm(s.id, a!.id, card.key, true)
    // The reply goes on and ends ("started"), while the clip is still at "Google".
    let ms = await h.idle(s.id)
    a = replies(ms).at(-1)!
    expect(a.status).toBe('done')
    expect(tool(a)).toMatchObject({ status: 'running', detached: true })
    expect(clipOf(a)).toBeUndefined()
    expect(videoPosts()).toHaveLength(1)
    expect(videoPosts()[0]).toMatchObject({
      store: false,
      stream: true,
      response_format: { duration: '4s', resolution: '360p', aspect_ratio: '16:9' }
    })
    // The chat isn't blocked: another message gets its reply meanwhile.
    await h.chat.send(s.id, geminiDraft('thanks, what else can you do?'))
    ms = await h.idle(s.id)
    expect(replies(ms).at(-1)!.text).toMatch(/Gemini heard/)
    // Google finishes: the clip is saved into its card and the library, counted once.
    h.gemini.releaseVideo()
    ms = await until(s.id, (m) => tool(replies(m)[0])?.status === 'done' && !!clipOf(replies(m)[0]))
    a = replies(ms)[0]
    const asset = h.db.assets.get(clipOf(a)!.assetId!)!
    expect(asset.mime).toBe('video/mp4')
    expect(asset.media).toBe('video')
    expect(asset.imageRef).toEqual(GEMINI_VIDEO)
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'video')!
    await untilEvent(
      "expect(h!.jobs.get(job.id)?.state).toBe('done')",
      () => expect(h!.jobs.get(job.id)?.state).toBe('done'),
      harnessChanged(h!)
    )
    expect(h.spend.hasCounted(job.id)).toBe(true)
    // Nothing is ever deleted at Google (its Logs retention does that).
    expect(h.gemini.calls.some((c) => c.method === 'DELETE')).toBe(false)
    // Sent once.
    expect(videoPosts()).toHaveLength(1)
  })

  it('the video budget’s hard stop asks first (its bound counts); the daily cap doesn’t stop a clip', async () => {
    h = await chatHarness('clip-budget', {
      spending: {
        dailyCap: { enabled: true, usd: 0.05 },
        video: { enabled: true, usd: 0.5, hardStop: true }
      }
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, geminiDraft('make a video of the sea'))
    let a: Message | undefined
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        a = replies(await h!.messages(s.id)).at(-1)
        if (!tool(a) || tool(a)!.status === 'running') throw new Error('not yet')
      },
      { timeout: 10_000, interval: 20 }
    )
    const card = tool(a)!
    // Not the daily cap ($0.05, far under the clip): the video budget ($0.50, under the ~$0.69 bound).
    expect(card.status).toBe('waiting')
    expect(card.confirm?.items).toContain('budget:video')
    expect(card.confirm?.blocked).toBeUndefined()
    await h.chat.confirm(s.id, a!.id, card.key, false)
    await h.idle(s.id)
    expect(videoPosts()).toHaveLength(0)
  })

  it('with OpenAI’s built-in image tool too, create_video is offered (GPT chat + Omni)', async () => {
    h = await chatHarness('clip-native')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('hello', {
        chatModel: OPENAI_CHAT,
        imageModel: OPENAI_IMAGE,
        videoModel: GEMINI_VIDEO,
        video
      })
    )
    await h.idle(s.id)
    const body = h.fake.responses.bodies.find((b) => b.path === '/v1/responses')!.body
    const tools = (body.tools as { type: string; name?: string }[]).map((t) => t.name ?? t.type)
    expect(tools).toContain('image_generation')
    expect(tools).toContain('create_video')
  })

  it('a declined create_video isn’t offered again in that reply: the model is told, and a call to it gets no new card', async () => {
    h = await chatHarness('clip-declined')
    // A fake model that asks for the video again after every answer.
    h.geminiKey.value = h.geminiKey.value.replace('-ok-', '-again-')
    const s = h.chat.createSession()
    await h.chat.send(s.id, geminiDraft('make a video of the sea'))
    const ms = await until(s.id, (m) => tool(replies(m).at(-1))?.status === 'waiting')
    const a = replies(ms).at(-1)!
    await h.chat.confirm(s.id, a.id, tool(a)!.key, false)
    await h.idle(s.id)
    const done = replies(await h.messages(s.id)).at(-1)!
    const cards = (done.items ?? []).filter((i) => i.type === 'tool' && i.name === 'create_video')
    expect(cards).toHaveLength(1)
    expect((cards[0] as ReplyTool).status).toBe('refused')
    expect(done.status).toBe('done')
    expect(videoPosts()).toHaveLength(0)
    // The first request offered it; every later one in the reply doesn't, and says why.
    const chats = h.gemini.bodies.filter((b) => b.model === GEMINI_CHAT.model)
    const toolNames = (b: Record<string, unknown>) =>
      ((b.tools as { name?: string }[] | undefined) ?? []).map((t) => t.name)
    expect(chats.length).toBeGreaterThanOrEqual(3)
    expect(toolNames(chats[0])).toContain('create_video')
    for (const b of chats.slice(1)) expect(toolNames(b)).not.toContain('create_video')
    expect(JSON.stringify(chats[1].input)).toMatch(/declined create_video/)
    expect(JSON.stringify(chats.at(-1)!.input)).toMatch(/already declined create_video/)
  })

  it('two images over 10 s are refused before anything is sent (nothing charged)', async () => {
    h = await chatHarness('clip-two', {})
    const s = h.chat.createSession()
    // An image to start from, made first (img_1), then a second (img_2).
    await h.chat.send(
      s.id,
      h.draft('make a picture of a fox', { chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE })
    )
    await h.idle(s.id)
    await h.chat.send(
      s.id,
      h.draft('make a picture of a hen', { chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE })
    )
    await h.idle(s.id)
    await h.chat.send(s.id, {
      ...geminiDraft('animate img_1 and img_2 into a video'),
      video: { ...video, duration: 12 }
    })
    const ms = await h.idle(s.id)
    const card = tool(replies(ms).at(-1))!
    expect(card.status).toBe('refused')
    expect(card.note).toMatch(/at most 10 s/)
    expect(videoPosts()).toHaveLength(0)
  })
})

describe('Stop, and a restart mid-clip', () => {
  it('Stop ends the clip: over, may have been charged (held to the month’s end), never sent or checked again', async () => {
    h = await chatHarness('clip-stop')
    h.gemini.holdVideo()
    const s = h.chat.createSession()
    await h.chat.send(s.id, geminiDraft('make a video of rain'))
    await okClip(s.id)
    let ms = await until(s.id, (m) => !!tool(replies(m)[0])?.detached)
    const a = replies(ms)[0]
    expect(await h.chat.stopClip(s.id, a.id, tool(a)!.key)).toBe(true)
    ms = await until(s.id, (m) => tool(replies(m)[0])?.status === 'cancelled')
    expect(tool(replies(ms)[0])!.note).toMatch(/may still be charged/)
    h.gemini.releaseVideo()
    // The stopped clip's stream has ended (its lock is free): nothing came of it.
    await untilEvent(
      'the stopped clip’s stream to end',
      () => !h!.chat.videoBusy(),
      harnessChanged(h)
    )
    expect(clipOf(replies(await h.messages(s.id))[0])).toBeUndefined()
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'video')!
    expect(h.jobs.get(job.id)).toMatchObject({ state: 'cancelled', maybeCharged: true })
    expect(h.spend.todayVideo().reserved).toBeGreaterThan(0.3)
    expect(
      h.gemini.calls.filter((c) => c.method !== 'POST' && c.path.includes('interactions'))
    ).toHaveLength(0)
    expect(videoPosts()).toHaveLength(1)
  })

  it('a restart mid-clip: the clip is lost, may have been charged (held to the month’s end), never sent or checked again', async () => {
    h = await chatHarness('clip-restart')
    h.gemini.holdVideo()
    const s = h.chat.createSession()
    await h.chat.send(s.id, geminiDraft('make a video of a lighthouse'))
    await okClip(s.id)
    const ms = await until(s.id, (m) => !!tool(replies(m)[0])?.detached)
    const a = replies(ms)[0]
    const job = h.jobs.forMessage(a.id).find((j) => j.op === 'video')!
    // The app quits while Google is still making it.
    await h.restart()
    h.gemini.releaseVideo()
    await h.chat.recover()
    await untilEvent(
      "expect(h!.jobs.get(job.id)).toMatchObject({ state: 'failed', maybeCharged: true })",
      () => expect(h!.jobs.get(job.id)).toMatchObject({ state: 'failed', maybeCharged: true }),
      harnessChanged(h!)
    )
    const card = tool(replies(await h.messages(s.id))[0])!
    expect(card).toMatchObject({ status: 'failed', note: LOST_AT_CLOSE })
    expect(h.spend.todayVideo().reserved).toBeGreaterThan(0.3)
    // One POST in all: nothing is checked (no GET by id) or sent again, now or at the next start.
    await h.restart()
    const work = recoverWork(h.chat)
    await h.chat.recover()
    // Everything the start began has ended (a clip is never checked or sent again).
    await work.ended('every check the restart started')
    expect(videoPosts()).toHaveLength(1)
    expect(posts()).toHaveLength(posts().filter((c) => c.method === 'POST').length)
    expect(h.gemini.calls.filter((c) => c.path.startsWith('/v1beta/interactions/'))).toHaveLength(0)
    expect(h.db.assets.list().some((x) => x.media === 'video')).toBe(false)
  })
})

describe('the saved clip', () => {
  it('is described once it’s saved (its facts and poster, with ffmpeg when there is one)', async () => {
    const described: string[] = []
    h = await chatHarness(
      'clip-describe',
      {},
      { describeVideo: async (id) => void described.push(id) }
    )
    const s = h.chat.createSession()
    await h.chat.send(s.id, geminiDraft('make a video of a kite'))
    await okClip(s.id)
    const ms = await until(s.id, (m) => !!clipOf(replies(m)[0]))
    expect(described).toEqual([clipOf(replies(ms)[0])!.assetId])
    const asset = h.db.assets.get(described[0])!
    // Image to video and text to video keep their prompt; the lineage is "video" only with images.
    expect(asset.prompt).toMatch(/Gemini clip/)
    expect(asset.lineage).toBeUndefined()
  })
})

describe('Direct video', () => {
  it('your exact prompt to the video model: it always asks, then the clip finishes in its card', async () => {
    h = await chatHarness('clip-direct')
    const s = h.chat.createSession()
    const draft = {
      ...geminiDraft('A paper boat drifting on a pond'),
      mode: 'direct' as const,
      directVideo: true
    }
    const est = await h.chat.estimate(s.id, draft)
    // 1.10.1: the exact length and resolution that are sent.
    expect(est.models).toBe('Direct: Gemini Omni 1.2 Flash · 4 s, 360p')
    expect(est.confirm?.reason).toBe('video')
    expect(est.video?.boundUsd).toBeGreaterThan(est.cost.usd)
    const user = await h.chat.send(s.id, draft)
    await untilEvent(
      "const m = (await h!.messages(s.id)).find((x) => x.id === user.id)! m.status !== 'waiting' → false",
      async () => {
        const m = (await h!.messages(s.id)).find((x) => x.id === user.id)!
        if (m.status !== 'waiting') throw new Error('not waiting')
      },
      harnessChanged(h!)
    )
    await h.chat.confirm(s.id, user.id, null, true)
    const ms = await until(s.id, (m) => !!clipOf(replies(m)[0]))
    const a = replies(ms)[0]
    expect(a.status).toBe('done')
    expect(tool(a)).toMatchObject({ key: 'direct-video', status: 'done' })
    // Exactly the prompt: nothing rewritten.
    const body = videoPosts()[0]
    const text = (body.input as { content: { type: string; text?: string }[] }[])[0].content[0].text
    expect(text).toBe('A paper boat drifting on a pond')
  })
})
