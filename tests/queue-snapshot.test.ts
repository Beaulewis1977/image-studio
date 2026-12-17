// 1.10.2, item 4: the queue writes only the copy of a message it read. Its
// estimate can take a while (Animate SVG reads its SVG there): if the
// message is edited or removed meanwhile, nothing is written, held or sent
// for the older copy, and the queue looks again. A Retry does the same, and
// doesn't start while another reply has started. Each estimate is held at its
// SVG read (h.holdReads()) until the test releases it. Fake servers and temp
// folders only: no real API is called, nothing is charged.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, inFlight, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="2"/></svg>'
const chatPosts = () => h!.fake.responses.bodies.filter((b) => b.path === '/v1/responses')
/** Every chat request's text (to see which copy of a message went). */
const sentTexts = () => chatPosts().map((b) => JSON.stringify(b.body.input))
const byId = async (sid: string, id: string): Promise<Message | undefined> =>
  (await h!.messages(sid)).find((m) => m.id === id)

async function svgSource(): Promise<string> {
  const a = await h!.images.save({
    bytes: new TextEncoder().encode(SVG),
    mime: 'image/svg+xml',
    sessionId: null,
    messageId: null,
    n: 1,
    prompt: 'a dot'
  })
  return a.id
}

/** Wait until the message waits with a card other than `not`, and return it. */
async function cardOn(sid: string, id: string, not?: string) {
  await until(
    'the message to wait with a card',
    async () => {
      const m = await byId(sid, id)
      return m?.status === 'waiting' && !!m.confirm?.card && m.confirm.card !== not
    },
    harnessChanged(h!)
  )
  return (await byId(sid, id))!.confirm!
}

describe('the queue writes only the copy it read', () => {
  it('edited while its estimate reads the SVG: the edit is kept, the old text is never sent', async () => {
    h = await chatHarness('snap-edit', { spending: { askAboveUsd: 0 } })
    const s = h.chat.createSession()
    const svg = await svgSource()
    const m = await h.chat.send(s.id, {
      ...h.draft('Animate it: make it pulse'),
      animate: { sourceId: svg }
    })
    const card = await cardOn(s.id, m.id)
    // Your OK; the queue's estimate is held at the SVG read.
    const hold = h.holdReads()
    await h.chat.confirm(s.id, m.id, null, true, undefined, card.card)
    await hold.reached
    await h.chat.editQueued(s.id, m.id, 'Animate it: make it spin')
    hold.release()
    // The queue looks again: the edited text asks with its own card.
    const fresh = await cardOn(s.id, m.id, card.card)
    expect((await byId(s.id, m.id))!.text).toBe('Animate it: make it spin')
    expect(chatPosts()).toHaveLength(0)
    await h.chat.confirm(s.id, m.id, null, true, undefined, fresh.card)
    await h.idle(s.id)
    expect(chatPosts()).toHaveLength(1)
    expect(sentTexts()[0]).toContain('make it spin')
    expect(sentTexts().join()).not.toContain('make it pulse')
  })

  it('removed while its estimate reads the SVG: it stays removed, nothing is sent, the next one goes', async () => {
    h = await chatHarness('snap-remove', { spending: { askAboveUsd: 0 } })
    const s = h.chat.createSession()
    const svg = await svgSource()
    const m = await h.chat.send(s.id, {
      ...h.draft('Animate it: make it pulse'),
      animate: { sourceId: svg }
    })
    const card = await cardOn(s.id, m.id)
    const next = await h.chat.send(s.id, h.draft('Then tell me about kites', { mode: 'general' }))
    // Every pass of the queue from here on, the held one included.
    const passes = inFlight(h.chat, 'pump')
    const hold = h.holdReads()
    await h.chat.confirm(s.id, m.id, null, true, undefined, card.card)
    await hold.reached
    await h.chat.removeQueued(s.id, m.id)
    hold.release()
    // Once the held pass (and any it started) has ended: the queue came to
    // the next message (it asks too), and nothing was sent for the removed one.
    await passes.ended('every pass of the queue to end', 2)
    await cardOn(s.id, next.id)
    expect(await byId(s.id, m.id)).toBeUndefined()
    expect(chatPosts()).toHaveLength(0)
    expect(h.jobs.all()).toEqual([])
    expect((await h.messages(s.id)).filter((x) => x.role === 'assistant')).toEqual([])
  })
})

describe('a queue pass goes on only with the queue it read', () => {
  it('another message sent first while its estimate reads the SVG: it doesn’t go past that message’s card', async () => {
    h = await chatHarness('snap-queue', { spending: { askAboveUsd: 0 } })
    const s = h.chat.createSession()
    const svg = await svgSource()
    const a = await h.chat.send(s.id, {
      ...h.draft('Animate it: make it pulse'),
      animate: { sourceId: svg }
    })
    const card = await cardOn(s.id, a.id)
    const passes = inFlight(h.chat, 'pump')
    const hold = h.holdReads()
    // Your OK on A: its pass of the queue is held at the SVG read.
    await h.chat.confirm(s.id, a.id, null, true, undefined, card.card)
    await hold.reached
    // B, a clip (it asks first), is sent and put first ("Send this now"): it waits with its card.
    const b = await h.chat.send(s.id, {
      ...h.draft('A paper boat', {
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        videoModel: GEMINI_VIDEO,
        video: { duration: 4, resolution: '360p', aspectRatio: '16:9' }
      }),
      mode: 'direct' as const,
      directVideo: true
    })
    await h.chat.stopAndSendNow(s.id, b.id)
    await cardOn(s.id, b.id)
    hold.release()
    // Every pass of the queue ends with nothing sent: A stays queued behind B's card.
    await passes.ended('every pass of the queue to end', 3)
    expect((await byId(s.id, a.id))!.status).toBe('queued')
    expect((await byId(s.id, b.id))!.status).toBe('waiting')
    expect(chatPosts()).toHaveLength(0)
    expect((await h.messages(s.id)).filter((m) => m.role === 'assistant')).toEqual([])
    expect(h.jobs.all()).toEqual([])
  })

  it('“Send this now” on another message while its estimate reads the SVG: that message goes first', async () => {
    h = await chatHarness('snap-order', { spending: { askAboveUsd: 100 } })
    const s = h.chat.createSession()
    const svg = await svgSource()
    const passes = inFlight(h.chat, 'pump')
    const hold = h.holdReads()
    // A's pass of the queue is held at the SVG read; B waits behind it.
    const a = await h.chat.send(s.id, {
      ...h.draft('Animate it: make it pulse'),
      animate: { sourceId: svg }
    })
    await hold.reached
    const b = await h.chat.send(s.id, {
      ...h.draft('Animate it: make it spin'),
      animate: { sourceId: svg }
    })
    // B put first: its own pass is held at the read too (nothing is paused).
    await h.chat.stopAndSendNow(s.id, b.id)
    hold.release()
    await passes.ended('every pass of the queue to end', 3)
    await h.idle(s.id)
    // B went first, then A: an older pass never sent A ahead of it.
    const texts = chatPosts().map((p) => JSON.stringify(p.body.input))
    expect(texts).toHaveLength(2)
    expect(texts[0]).toContain('make it spin')
    expect(texts[1]).toContain('make it pulse')
    expect((await byId(s.id, a.id))!.status).toBe('done')
  })

  it('the queue paused while its estimate reads the SVG (by any path): nothing is sent', async () => {
    h = await chatHarness('snap-paused', { spending: { askAboveUsd: 100 } })
    const s = h.chat.createSession()
    const svg = await svgSource()
    const passes = inFlight(h.chat, 'pump')
    const hold = h.holdReads()
    const a = await h.chat.send(s.id, {
      ...h.draft('Animate it: make it pulse'),
      animate: { sourceId: svg }
    })
    await hold.reached
    // Paused from inside (no path found pauses it without changing the queue
    // too; the pass's check covers it on its own).
    ;(h.chat as unknown as { rts: Map<string, { paused: boolean }> }).rts.get(s.id)!.paused = true
    hold.release()
    await passes.ended('every pass of the queue to end', 1)
    expect((await byId(s.id, a.id))!.status).toBe('queued')
    expect(chatPosts()).toHaveLength(0)
    expect((await h.messages(s.id)).filter((m) => m.role === 'assistant')).toEqual([])
  })
})

describe('a Retry goes on only with the copy it read', () => {
  /** A failed reply to an Animate SVG message (its Retry's estimate reads the SVG). */
  async function failedAnimate(name: string) {
    h = await chatHarness(name, { spending: { askAboveUsd: 100 } })
    h.key.value = 'sk-fake-servererror-snapretry0001'
    const s = h.chat.createSession()
    const svg = await svgSource()
    await h.chat.send(s.id, { ...h.draft('Animate it: make it pulse'), animate: { sourceId: svg } })
    const a = (await h.idle(s.id)).filter((m) => m.role === 'assistant').at(-1)!
    expect(a.status).toBe('failed')
    h.key.value = 'sk-fake-ok-snapretryretry00002'
    return { sid: s.id, a, before: chatPosts().length }
  }

  it('Cancel while its estimate reads the SVG: nothing is sent', async () => {
    const { sid, a, before } = await failedAnimate('snap-retry-cancel')
    h!.settings.spending.askAboveUsd = 0
    await h!.chat.retry(sid, a.id)
    const card = (await byId(sid, a.id))!.confirm!
    const hold = h!.holdReads()
    const retried = h!.chat.confirmRetry(sid, a.id, true, undefined, card.card)
    await hold.reached
    await h!.chat.confirmRetry(sid, a.id, false)
    hold.release()
    await retried
    expect(chatPosts()).toHaveLength(before)
    expect((await byId(sid, a.id))!.confirm).toBeUndefined()
    expect((await h!.messages(sid)).filter((m) => m.role === 'assistant')).toHaveLength(1)
  })

  it('a reply started while its estimate reads the SVG: the Retry doesn’t start another', async () => {
    const { sid, a, before } = await failedAnimate('snap-retry-live')
    // A message waits for your OK meanwhile (over your per-request limit).
    h!.settings.spending.askAboveUsd = 0
    const w = await h!.chat.send(sid, h!.draft('Tell me about kites', { mode: 'general' }))
    const card = await cardOn(sid, w.id)
    h!.settings.spending.askAboveUsd = 100
    const hold = h!.holdReads()
    const retried = h!.chat.retry(sid, a.id)
    await hold.reached
    // Your OK on the waiting message: its reply starts while the Retry is held.
    await h!.chat.confirm(sid, w.id, null, true, undefined, card.card)
    await until(
      'its reply to start',
      async () => (await byId(sid, w.id))?.status === 'done',
      harnessChanged(h!)
    )
    hold.release()
    await expect(retried).rejects.toThrow('Wait for the reply under way, or stop it first.')
    await h!.idle(sid)
    expect(chatPosts()).toHaveLength(before + 1)
    expect((await h!.messages(sid)).filter((m) => m.role === 'assistant')).toHaveLength(2)
  })
})
