// 1.10.2: an OK counts only for the card it was given on. Every card you can
// OK (a waiting message, a Retry, a Next step and a tool card) has its own
// id, new each time it's shown, and an OK names it: an OK given on a card
// that was replaced since (the second click of a double-click that lands
// after the card was worked out again) isn't counted, nothing is approved,
// held or sent, and the card showing stays. A card saved before 1.10.2 has
// no id: its first OK approves nothing and gets a fresh card. Fake servers
// and temp folders only: no real API is called, nothing is charged.

import { readFile, writeFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
import { CARD_CHANGED } from '../src/main/chat/card'
import { messagesPath } from '../src/main/chat/session-log'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  OPENAI_IMAGE,
  type ChatHarness
} from './chat-harness'
import { fakeTool } from './fake-tool'
import { harnessChanged, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  h?.gemini.releaseVideo()
  await h?.close()
  h = undefined
})

const clip = { duration: 4, resolution: '360p', aspectRatio: '16:9' }
/** A Direct clip (every clip asks first, on the PC), or a chat that may call create_video. */
const clipDraft = (text: string, direct = true) => ({
  ...h!.draft(text, {
    chatModel: GEMINI_CHAT,
    imageModel: GEMINI_IMAGE,
    videoModel: GEMINI_VIDEO,
    video: clip
  }),
  ...(direct ? { mode: 'direct' as const, directVideo: true } : {})
})
const videoPosts = () =>
  h!.gemini.bodies.filter(
    (b) => (b.response_format as { type?: string } | undefined)?.type === 'video'
  )
const imagePosts = () => h!.fake.responses.bodies.filter((b) => b.path.startsWith('/v1/images/'))
const chatPosts = () => h!.fake.responses.bodies.filter((b) => b.path === '/v1/responses')
const byId = async (sid: string, id: string): Promise<Message | undefined> =>
  (await h!.messages(sid)).find((m) => m.id === id)
const lastReply = async (sid: string): Promise<Message | undefined> =>
  (await h!.messages(sid)).filter((m) => m.role === 'assistant').at(-1)
const waitingTool = async (sid: string, name: string) => {
  const a = await lastReply(sid)
  const t = (a?.items ?? []).find(
    (i): i is ReplyTool => i.type === 'tool' && i.name === name && i.status === 'waiting'
  )
  return a && t ? { a, t } : undefined
}

/** Wait until the message waits with a card other than `not`, and return it. */
async function cardOn(sid: string, id: string, not?: string) {
  await until(
    'the message to wait with a fresh card',
    async () => {
      const m = await byId(sid, id)
      return m?.status === 'waiting' && !!m.confirm?.card && m.confirm.card !== not
    },
    harnessChanged(h!)
  )
  return (await byId(sid, id))!.confirm!
}

describe('a waiting message', () => {
  it('a double-click across repricing: the second OK, from the replaced card, isn’t counted', async () => {
    h = await chatHarness('ok-card-double')
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, clipDraft('A paper boat'))
    const a = await cardOn(s.id, sent.id)
    expect(a.items).toEqual(['video'])
    // Your per-request limit lowered while it waits: the next check adds a reason.
    h.settings.spending.askAboveUsd = 0
    // The first click (card A): counted; the queue works it out again and asks again.
    await h.chat.confirm(s.id, sent.id, null, true, undefined, a.card)
    const b = await cardOn(s.id, sent.id, a.card)
    expect(b.items).toEqual(['video', 'over-limit'])
    // The second click, still from card A, lands now: not counted, nothing changes.
    await expect(h.chat.confirm(s.id, sent.id, null, true, undefined, a.card)).rejects.toThrow(
      CARD_CHANGED
    )
    const still = (await byId(s.id, sent.id))!
    expect(still.status).toBe('waiting')
    expect(still.confirm?.card).toBe(b.card)
    expect((await h.messages(s.id)).filter((m) => m.role === 'assistant')).toEqual([])
    expect(videoPosts()).toHaveLength(0)
    expect(h.jobs.all().filter((j) => j.op === 'video')).toEqual([])
    // An OK on the card showing sends it, once.
    await h.chat.confirm(s.id, sent.id, null, true, undefined, b.card)
    await until('the clip to be sent', () => videoPosts().length === 1, harnessChanged(h))
    expect(videoPosts()).toHaveLength(1)
  })

  it('an OK that names no card (a page from before 1.10.2) isn’t counted', async () => {
    h = await chatHarness('ok-card-none')
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, clipDraft('A paper boat'))
    await cardOn(s.id, sent.id)
    await expect(h.chat.confirm(s.id, sent.id, null, true)).rejects.toThrow(CARD_CHANGED)
    expect((await byId(s.id, sent.id))!.status).toBe('waiting')
    expect(videoPosts()).toHaveLength(0)
  })

  it('a card saved before 1.10.2 (no id): its first OK approves nothing and gets a fresh card', async () => {
    h = await chatHarness('ok-card-old')
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, clipDraft('A paper boat'))
    await cardOn(s.id, sent.id)
    // The app closes; its card is rewritten as 1.10.1 saved it (no id).
    await h.restart({
      before: async () => {
        const file = messagesPath(h!.dataDir, s.id)
        const rows = (await readFile(file, 'utf8')).split('\n').filter(Boolean)
        const old = rows.map((line) => {
          const row = JSON.parse(line) as { t: string; m?: Message }
          if (row.t === 'put' && row.m?.confirm) delete row.m.confirm.card
          return JSON.stringify(row)
        })
        await writeFile(file, old.join('\n') + '\n')
      }
    })
    const saved = (await byId(s.id, sent.id))!
    expect(saved.status).toBe('waiting')
    expect(saved.confirm?.card).toBeUndefined()
    // Its OK (the page sends the card it shows: none) approves nothing.
    await h.chat.confirm(s.id, sent.id, null, true, undefined, saved.confirm?.card)
    const fresh = await cardOn(s.id, sent.id)
    expect(fresh.items).toEqual(['video'])
    expect(videoPosts()).toHaveLength(0)
    // The fresh card's OK sends it, once.
    await h.ok(s.id, sent.id)
    await until('the clip to be sent', () => videoPosts().length === 1, harnessChanged(h))
    expect(videoPosts()).toHaveLength(1)
  })

  it('from the phone: an OK the phone may give counts only with its card', async () => {
    h = await chatHarness(
      'ok-card-phone',
      { spending: { askAboveUsd: 0.0001 } },
      {
        phonePolicy: () => ({ confirmOnPc: false })
      }
    )
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, h.draft('Draw a red fox'), 'phone')
    const card = await cardOn(s.id, sent.id)
    expect(card).toMatchObject({ reason: 'over-limit' })
    expect(card.pcOnly).toBeUndefined()
    await expect(h.chat.confirm(s.id, sent.id, null, true, 'phone')).rejects.toThrow(CARD_CHANGED)
    expect((await byId(s.id, sent.id))!.status).toBe('waiting')
    expect(chatPosts()).toHaveLength(0)
    await h.chat.confirm(s.id, sent.id, null, true, 'phone', card.card)
    const ms = await h.idle(s.id)
    expect(ms.find((m) => m.role === 'assistant')?.status).toBe('done')
    expect(chatPosts()).toHaveLength(1)
  })
})

describe('a Retry card', () => {
  it('a double-click across repricing: the second OK, from the replaced card, isn’t counted', async () => {
    h = await chatHarness('ok-card-retry')
    h.key.value = 'sk-fake-servererror-okcardretry01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red fox', { mode: 'direct', imageModel: OPENAI_IMAGE }))
    const failed = (await h.idle(s.id)).filter((m) => m.role === 'assistant').at(-1)!
    expect(failed.status).toBe('failed')
    h.key.value = 'sk-fake-ok-okcardretryretry02'
    const before = imagePosts().length
    // Retry asks (over your per-request limit): card A.
    h.settings.spending.askAboveUsd = 0
    await h.chat.retry(s.id, failed.id)
    const a = (await byId(s.id, failed.id))!.confirm!
    expect(a.items).toEqual(['over-limit'])
    expect(a.card).toBeTruthy()
    // A budget with a hard stop is filled meanwhile: the Retry asks again (card B).
    h.settings.spending.overall = { enabled: true, usd: 0.000001, hardStop: true }
    await h.chat.confirmRetry(s.id, failed.id, true, undefined, a.card)
    const b = (await byId(s.id, failed.id))!.confirm!
    expect(b.items).toEqual(['budget:overall', 'over-limit'])
    expect(b.card).not.toBe(a.card)
    expect(imagePosts()).toHaveLength(before)
    // The second click, still from card A: not counted, nothing sent.
    await expect(h.chat.confirmRetry(s.id, failed.id, true, undefined, a.card)).rejects.toThrow(
      CARD_CHANGED
    )
    expect((await byId(s.id, failed.id))!.confirm?.card).toBe(b.card)
    expect(imagePosts()).toHaveLength(before)
    // The card showing: sent once.
    await h.chat.confirmRetry(s.id, failed.id, true, undefined, b.card)
    await h.idle(s.id)
    expect(imagePosts()).toHaveLength(before + 1)
  })
})

describe('an OK when no card is showing', () => {
  it('a waiting message with no card showing: an OK approves nothing and runs nothing', async () => {
    h = await chatHarness('ok-card-no-card')
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, clipDraft('A paper boat'))
    await cardOn(s.id, sent.id)
    // The app closes; the message is left waiting with no card at all.
    await h.restart({
      before: async () => {
        const file = messagesPath(h!.dataDir, s.id)
        const rows = (await readFile(file, 'utf8')).split('\n').filter(Boolean)
        const none = rows.map((line) => {
          const row = JSON.parse(line) as { t: string; m?: Message }
          if (row.t === 'put' && row.m?.id === sent.id) delete row.m.confirm
          return JSON.stringify(row)
        })
        await writeFile(file, none.join('\n') + '\n')
      }
    })
    expect((await byId(s.id, sent.id))!).toMatchObject({ status: 'waiting' })
    await h.chat.confirm(s.id, sent.id, null, true)
    const after = (await byId(s.id, sent.id))!
    expect(after.status).toBe('waiting')
    expect(after.confirm).toBeUndefined()
    expect(videoPosts()).toHaveLength(0)
  })

  it('a Retry cancelled from the phone, then the PC’s late OK on its old card: nothing approved or run', async () => {
    h = await chatHarness('ok-card-retry-cancelled')
    h.key.value = 'sk-fake-servererror-okcardcancel01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red fox', { mode: 'direct', imageModel: OPENAI_IMAGE }))
    const failed = (await h.idle(s.id)).filter((m) => m.role === 'assistant').at(-1)!
    expect(failed.status).toBe('failed')
    h.key.value = 'sk-fake-ok-okcardcancelcancel02'
    const before = imagePosts().length
    h.settings.spending.askAboveUsd = 0
    await h.chat.retry(s.id, failed.id)
    const card = (await byId(s.id, failed.id))!.confirm!
    // Cancelled from the phone; the PC still shows the card.
    await h.chat.confirmRetry(s.id, failed.id, false, 'phone')
    expect((await byId(s.id, failed.id))!.confirm).toBeUndefined()
    // Now it needs no OK at all: a Retry would just go.
    h.settings.spending.askAboveUsd = 100
    // The PC's OK on the card it showed: no card is showing, so nothing happens.
    await h.chat.confirmRetry(s.id, failed.id, true, undefined, card.card)
    expect((await byId(s.id, failed.id))!.confirm).toBeUndefined()
    expect((await h.messages(s.id)).filter((m) => m.role === 'assistant')).toHaveLength(1)
    expect(imagePosts()).toHaveLength(before)
  })
})

describe('cards in a reply', () => {
  it('a tool card (create_video) asked again: the OK from the first card isn’t counted for it', async () => {
    h = await chatHarness('ok-card-tool')
    const s = h.chat.createSession()
    await h.chat.send(s.id, clipDraft('make a video of a kite', false))
    await until(
      'create_video to wait',
      async () => !!(await waitingTool(s.id, 'create_video')),
      harnessChanged(h)
    )
    const first = (await waitingTool(s.id, 'create_video'))!
    expect(first.t.confirm?.items).toEqual(['video'])
    const a = first.t.confirm!.card!
    // Your per-request limit lowered while it waits: after your OK it asks again.
    h.settings.spending.askAboveUsd = 0
    await h.chat.confirm(s.id, first.a.id, first.t.key, true, undefined, a)
    await until(
      'the card to be asked again',
      async () => {
        const w = await waitingTool(s.id, 'create_video')
        return !!w && w.t.confirm?.card !== a
      },
      harnessChanged(h)
    )
    const again = (await waitingTool(s.id, 'create_video'))!
    expect(again.t.key).toBe(first.t.key)
    expect(again.t.confirm?.items).toEqual(['video', 'over-limit'])
    // The second click, still from the first card: not counted; it still waits.
    await expect(h.chat.confirm(s.id, first.a.id, first.t.key, true, undefined, a)).rejects.toThrow(
      CARD_CHANGED
    )
    expect((await waitingTool(s.id, 'create_video'))?.t.confirm?.card).toBe(again.t.confirm!.card)
    expect(videoPosts()).toHaveLength(0)
    // The card showing: the clip is sent, once.
    await h.chat.confirm(s.id, first.a.id, first.t.key, true, undefined, again.t.confirm!.card)
    await until('the clip to be sent', () => videoPosts().length === 1, harnessChanged(h))
    expect(videoPosts()).toHaveLength(1)
  })

  it('a Next step card asked again: the OK from the first card isn’t counted for it', async () => {
    const f = fakeTool()
    h = await chatHarness('ok-card-next', { spending: { askAboveUsd: 0.01 } }, { tools: [f.tool] })
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, h.draft('Make a picture of a fox and a note'))
    await cardOn(s.id, sent.id)
    await h.ok(s.id, sent.id)
    await until(
      'the Next step card',
      async () => !!(await waitingTool(s.id, 'next_step')),
      harnessChanged(h)
    )
    expect(f.runs).toHaveLength(1)
    const first = (await waitingTool(s.id, 'next_step'))!
    expect(first.t.confirm?.items).toEqual(['over-limit'])
    const a = first.t.confirm!.card!
    // A budget with a hard stop is filled meanwhile: after your OK it asks again.
    h.settings.spending.overall = { enabled: true, usd: 0.000001, hardStop: true }
    await h.chat.confirm(s.id, first.a.id, first.t.key, true, undefined, a)
    await until(
      'the Next step card to be asked again',
      async () => {
        const w = await waitingTool(s.id, 'next_step')
        return !!w && w.t.confirm?.card !== a
      },
      harnessChanged(h)
    )
    const again = (await waitingTool(s.id, 'next_step'))!
    expect(again.t.confirm?.items).toEqual(['budget:overall', 'over-limit'])
    await expect(h.chat.confirm(s.id, first.a.id, first.t.key, true, undefined, a)).rejects.toThrow(
      CARD_CHANGED
    )
    expect((await waitingTool(s.id, 'next_step'))?.t.confirm?.card).toBe(again.t.confirm!.card)
    expect(chatPosts()).toHaveLength(1)
    // The card showing: the step goes.
    await h.chat.confirm(s.id, first.a.id, first.t.key, true, undefined, again.t.confirm!.card)
    const done = (await h.idle(s.id)).filter((m) => m.role === 'assistant').at(-1)!
    expect(done.status).toBe('done')
    expect(chatPosts()).toHaveLength(2)
    expect(f.runs).toHaveLength(1)
  })
})

/** The prompt a Direct clip sent (its first input's text). */
const sentText = (body: Record<string, unknown>): string | undefined =>
  (body.input as { content: { type: string; text?: string }[] }[])[0].content[0].text
const CHANGED = 'Changed since your OK (the message, a price or an app update), so it asks again. '

describe('a waiting message’s card binds its request', () => {
  it('edited while it waits: the OK on its old card sends nothing; a fresh card asks with the new amount', async () => {
    h = await chatHarness('ok-binds-edit')
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, clipDraft('A paper boat'))
    const a = await cardOn(s.id, sent.id)
    // A much longer prompt: the most it can cost is higher.
    const longer = `A paper boat ${'drifting slowly across a calm, misty pond at dawn, '.repeat(2000)}`
    await h.chat.editQueued(s.id, sent.id, longer)
    expect((await byId(s.id, sent.id))!.confirm?.card).toBe(a.card)
    // Your OK on the card as it was shown (it's the card showing): counted for
    // its own request only, so the queue asks again with the new amount.
    await h.chat.confirm(s.id, sent.id, null, true, undefined, a.card)
    const b = await cardOn(s.id, sent.id, a.card)
    expect(b.message.startsWith(`${CHANGED}Video is expensive: 4 s, 360p, about `)).toBe(true)
    expect(b.estimateUsd).toBeGreaterThan(a.estimateUsd + 0.05)
    expect(b.binds).not.toBe(a.binds)
    expect(videoPosts()).toHaveLength(0)
    // The fresh card's OK sends the new text, once.
    await h.chat.confirm(s.id, sent.id, null, true, undefined, b.card)
    await until('the clip to be sent', () => videoPosts().length === 1, harnessChanged(h))
    expect(videoPosts()).toHaveLength(1)
    expect(sentText(videoPosts()[0])).toBe(longer.trim())
  })

  it('edited, then “Send this now”: the first OK on the fresh card sends it (no OK lost)', async () => {
    h = await chatHarness('ok-binds-edit-now')
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, clipDraft('A paper boat'))
    const a = await cardOn(s.id, sent.id)
    await h.chat.editQueued(s.id, sent.id, 'A paper boat at dusk')
    await h.chat.stopAndSendNow(s.id, sent.id)
    const b = await cardOn(s.id, sent.id, a.card)
    expect(b.message.startsWith(CHANGED)).toBe(false)
    await h.chat.confirm(s.id, sent.id, null, true, undefined, b.card)
    await until('the clip to be sent', () => videoPosts().length === 1, harnessChanged(h))
    expect(sentText(videoPosts()[0])).toBe('A paper boat at dusk')
  })

  it('edited while the daily cap stops it, then Resume queue: the first OK on the fresh card sends it', async () => {
    h = await chatHarness('ok-binds-edit-resume', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 0.000001 } }
    })
    const s = h.chat.createSession()
    const sent = await h.chat.send(
      s.id,
      h.draft('a red fox', { mode: 'direct', imageModel: OPENAI_IMAGE })
    )
    const blocked = await cardOn(s.id, sent.id)
    expect(blocked).toMatchObject({ reason: 'daily-cap', blocked: true })
    await h.chat.editQueued(s.id, sent.id, 'a red fox in the snow')
    h.settings.spending.dailyCap = { enabled: true, usd: 100 }
    h.settings.spending.askAboveUsd = 0
    await h.chat.resumeQueue(s.id)
    const fresh = await cardOn(s.id, sent.id, blocked.card)
    expect(fresh.items).toEqual(['over-limit'])
    await h.chat.confirm(s.id, sent.id, null, true, undefined, fresh.card)
    await h.idle(s.id)
    expect(imagePosts()).toHaveLength(1)
    expect((await byId(s.id, sent.id))!.status).toBe('done')
  })

  it('a price raised while it waits: the OK on its card sends nothing; a fresh card asks at the new price', async () => {
    h = await chatHarness('ok-binds-price')
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, clipDraft('A paper boat'))
    const a = await cardOn(s.id, sent.id)
    // Your own price for its video (Settings → Billing & budget): twice the bundled one.
    h.settings.spending.providers.google.priceOverrides = [
      { model: 'gemini-omni-1.2-flash', unit: 'video_output_token', usd: 24 }
    ]
    await h.chat.confirm(s.id, sent.id, null, true, undefined, a.card)
    const b = await cardOn(s.id, sent.id, a.card)
    expect(b.message.startsWith(CHANGED)).toBe(true)
    expect(b.estimateUsd).toBeGreaterThan(a.estimateUsd)
    expect(videoPosts()).toHaveLength(0)
    await h.chat.confirm(s.id, sent.id, null, true, undefined, b.card)
    await until('the clip to be sent', () => videoPosts().length === 1, harnessChanged(h))
    // Held at the new price: what the fresh card showed (its bound).
    const job = h.jobs.all().find((j) => j.op === 'video')!
    expect(job.hold).toBeCloseTo(b.estimateUsd, 9)
  })

  it('a clip whose longest length changed after its card was shown: a fresh card says the new length', async () => {
    h = await chatHarness('ok-binds-longest')
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, clipDraft('A paper boat'))
    const a = await cardOn(s.id, sent.id)
    expect(a.message).toMatch(/^Video is expensive: 4 s, 360p, about /)
    // The same app, with a capability map whose 360p clips are at most 3 s
    // (as an update can change it): the clip would now be fitted to 3 s.
    const real = h.registry.model.bind(h.registry)
    vi.spyOn(h.registry, 'model').mockImplementation((ref) => {
      const info = real(ref)
      return ref?.model === GEMINI_VIDEO.model && info?.video
        ? { ...info, video: { ...info.video, longest: { ...info.video.longest, '360p': 3 } } }
        : info
    })
    await h.chat.confirm(s.id, sent.id, null, true, undefined, a.card)
    const b = await cardOn(s.id, sent.id, a.card)
    expect(b.message.startsWith(`${CHANGED}Video is expensive: 3 s, 360p, about `)).toBe(true)
    expect(videoPosts()).toHaveLength(0)
    await h.chat.confirm(s.id, sent.id, null, true, undefined, b.card)
    await until('the clip to be sent', () => videoPosts().length === 1, harnessChanged(h))
    expect(videoPosts()[0]).toMatchObject({
      response_format: { duration: '3s', resolution: '360p' }
    })
  })

  it('after a restart of the same app: the saved card’s OK sends it (nothing asks twice)', async () => {
    h = await chatHarness('ok-binds-restart')
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, clipDraft('A paper boat'))
    const a = await cardOn(s.id, sent.id)
    await h.restart()
    expect((await byId(s.id, sent.id))!.confirm?.card).toBe(a.card)
    await h.chat.confirm(s.id, sent.id, null, true, undefined, a.card)
    await until('the clip to be sent', () => videoPosts().length === 1, harnessChanged(h))
    expect(videoPosts()).toHaveLength(1)
  })

  it('after an update (another version): the saved card’s OK sends nothing; a fresh card asks', async () => {
    h = await chatHarness('ok-binds-update', {}, { appVersion: '1.10.2' })
    const s = h.chat.createSession()
    const sent = await h.chat.send(s.id, clipDraft('A paper boat'))
    const a = await cardOn(s.id, sent.id)
    await h.restart({ version: '1.10.3' })
    await h.chat.confirm(s.id, sent.id, null, true, undefined, a.card)
    const b = await cardOn(s.id, sent.id, a.card)
    expect(b.message.startsWith(CHANGED)).toBe(true)
    expect(b.binds).not.toBe(a.binds)
    expect(videoPosts()).toHaveLength(0)
    await h.chat.confirm(s.id, sent.id, null, true, undefined, b.card)
    await until('the clip to be sent', () => videoPosts().length === 1, harnessChanged(h))
    expect(videoPosts()).toHaveLength(1)
  })

  it('normal use: OK’d while another reply runs, it’s sent when that reply ends, with no second card', async () => {
    h = await chatHarness('ok-binds-queue', { spending: { askAboveUsd: 0.05 } })
    const s = h.chat.createSession()
    // A Chat message that may make an image: over your per-request limit, so it waits.
    const waiting = await h.chat.send(s.id, h.draft('Draw a red fox'))
    const card = await cardOn(s.id, waiting.id)
    expect(card.items).toEqual(['over-limit'])
    // A short text message goes first ("Send this now"), and its reply is held.
    h.fake.holdSlow()
    h.key.value = 'sk-fake-slow-okbindsqueue00001'
    const first = await h.chat.send(s.id, h.draft('Tell me about kites', { mode: 'general' }))
    await h.chat.stopAndSendNow(s.id, first.id)
    // It reached the fake (held there): its reply is under way.
    await until(
      'the first reply to be under way',
      () =>
        h!.fake.calls.filter((c) => c.method === 'POST' && c.path === '/v1/responses').length === 1,
      harnessChanged(h)
    )
    // Your OK while that reply runs: the chat grows before the message goes.
    await h.chat.confirm(s.id, waiting.id, null, true, undefined, card.card)
    expect((await byId(s.id, waiting.id))!.status).toBe('queued')
    h.key.value = 'sk-fake-ok-okbindsqueueok00002'
    h.fake.releaseSlow()
    const ms = await h.idle(s.id)
    // Sent with no second card, at a higher amount (the chat's history grew).
    const sentMsg = ms.find((m) => m.id === waiting.id)!
    expect(sentMsg.status).toBe('done')
    expect(chatPosts()).toHaveLength(2)
    expect(sentMsg.estimate!.usd).toBeGreaterThan(card.estimateUsd)
  })
})

describe('a Retry card binds its request', () => {
  it('a price raised while it waits: the OK on its card sends nothing; a fresh card asks', async () => {
    h = await chatHarness('ok-binds-retry-price')
    h.key.value = 'sk-fake-servererror-okbindsretry01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red fox', { mode: 'direct', imageModel: OPENAI_IMAGE }))
    const failed = (await h.idle(s.id)).filter((m) => m.role === 'assistant').at(-1)!
    expect(failed.status).toBe('failed')
    h.key.value = 'sk-fake-ok-okbindsretryretry02'
    const before = imagePosts().length
    h.settings.spending.askAboveUsd = 0
    await h.chat.retry(s.id, failed.id)
    const a = (await byId(s.id, failed.id))!.confirm!
    h.settings.spending.providers.openai.priceOverrides = [
      { model: 'gpt-image-2.6-sunburst', unit: 'image_output_token', usd: 1000 }
    ]
    await h.chat.confirmRetry(s.id, failed.id, true, undefined, a.card)
    const b = (await byId(s.id, failed.id))!.confirm!
    expect(b.card).not.toBe(a.card)
    expect(b.message.startsWith(CHANGED)).toBe(true)
    expect(b.estimateUsd).toBeGreaterThan(a.estimateUsd)
    expect(imagePosts()).toHaveLength(before)
    await h.chat.confirmRetry(s.id, failed.id, true, undefined, b.card)
    await h.idle(s.id)
    expect(imagePosts()).toHaveLength(before + 1)
  })
})
