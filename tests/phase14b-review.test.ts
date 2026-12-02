// PR #34 review (Phase 14b), with the fake servers only (never a real API):
//  - the queue and Retry gate a helper message at the helper's own estimate
//    (as shown): its instructions and every chat image;
//  - a helper message's OK is given on the PC only, whatever Settings → Phone
//    & remote says;
//  - a mask or markup file is never attached (or sent) as an image;
//  - one Try again per helper reply at a time (the app refuses a second);
//  - a template keeps its mask when it was painted on the copy that went;
//  - changing a queued "Use in Direct" prompt records it as changed.
// Round 2:
//  - a mask or markup, or a copy of one, is never copied, attached or loaded
//    as an image (a layer already in a chat's history included);
//  - a Try again that stopped unfinished and may have been charged is sent
//    again only with its own Retry (which asks).
// (What was sent's numbering of uses and notes: tests/renderer-lib.test.ts.)

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Draft, Message } from '../src/shared/chat'
import { splitHelperReply } from '../src/shared/prompt-helper'
import { chatHarness, type ChatHarness } from './chat-harness'
import { maskPng, markupPng, photo } from './edit-fixtures'

type Json = Record<string, unknown>

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const posts = (x: ChatHarness): Json[] =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const OK_KEY = 'sk-fake-ok-reviewreview0123'
const FAIL_KEY = 'sk-fake-invalid_key-reviewreview01'

const helper = (x: ChatHarness, text: string, patch: Partial<Draft> = {}): Draft =>
  x.draft(text, {
    mode: 'general',
    helper: true,
    imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' },
    ...patch
  })

/** A chat with `n` images in it (sent as General messages), so the helper's estimate counts more. */
async function chatWithImages(x: ChatHarness, n: number): Promise<string> {
  const s = x.chat.createSession()
  for (let i = 0; i < n; i++) {
    const up = (await x.uploads.add(photo(32, 32, { seed: 40 + i }), `${i}.png`)).asset
    await x.chat.send(
      s.id,
      x.draft('look', { mode: 'general', attachments: [{ assetId: up.id, role: 'reference' }] })
    )
    await x.idle(s.id)
  }
  return s.id
}

/** A helper reply that failed (the fake server refused the key), to Retry. */
async function failedHelper(x: ChatHarness, sid: string, origin?: 'phone'): Promise<Message> {
  x.key.value = FAIL_KEY
  await x.chat.send(sid, helper(x, 'a frog sticker'), origin)
  const a = reply(await x.idle(sid))
  expect(a.status).toBe('failed')
  expect(a.helper).toBe(true)
  x.key.value = OK_KEY
  return a
}

describe('the gate when a helper message is sent', () => {
  it('uses the estimate shown for it (its instructions and every chat image), in the queue and on Retry', async () => {
    h = await chatHarness('r14b-gate')
    h.key.value = OK_KEY
    const sid = await chatWithImages(h, 5)
    const shown = (await h.chat.estimate(sid, helper(h, 'a frog sticker'))).cost.usd
    const general = (await h.chat.estimate(sid, h.draft('a frog sticker', { mode: 'general' })))
      .cost.usd
    expect(shown).toBeGreaterThan(general)
    // Your per-request limit between the two: the helper's message asks first.
    h.settings.spending.askAboveUsd = (shown + general) / 2
    const before = posts(h).length
    await h.chat.send(sid, helper(h, 'a frog sticker'))
    await expect
      .poll(async () => (await h!.messages(sid)).find((m) => m.status === 'waiting'))
      .toBeTruthy()
    const waiting = (await h.messages(sid)).find((m) => m.status === 'waiting')!
    expect(waiting.confirm?.reason).toBe('over-limit')
    // Never lower than shown.
    expect(waiting.estimate!.usd).toBeGreaterThanOrEqual(shown)
    expect(posts(h).length).toBe(before)
    await h.chat.removeQueued(sid, waiting.id)

    // Retry of a helper reply that failed: the same estimate, so it asks too.
    h.settings.spending.askAboveUsd = 100
    const a = await failedHelper(h, sid)
    h.settings.spending.askAboveUsd = (shown + general) / 2
    const sent = posts(h).length
    await h.chat.retry(sid, a.id)
    const after = (await h.messages(sid)).find((m) => m.id === a.id)!
    expect(after.confirm?.reason).toBe('over-limit')
    expect(after.status).toBe('failed')
    expect(posts(h).length).toBe(sent)
  })
})

describe('a helper message’s OK', () => {
  it('is given on the PC only, even with Confirm on PC off (a General message’s isn’t)', async () => {
    h = await chatHarness(
      'r14b-phone',
      { spending: { askAboveUsd: 0 } },
      { phonePolicy: () => ({ confirmOnPc: false }) }
    )
    h.key.value = OK_KEY
    const s = h.chat.createSession()
    const waitingIn = async (): Promise<Message> => {
      await expect
        .poll(async () => (await h!.messages(s.id)).find((m) => m.status === 'waiting'))
        .toBeTruthy()
      return (await h!.messages(s.id)).find((m) => m.status === 'waiting')!
    }
    // A General message from the phone: the phone may OK it (the policy is off).
    await h.chat.send(s.id, h.draft('hello', { mode: 'general' }), 'phone')
    const plain = await waitingIn()
    expect(plain.confirm?.pcOnly).toBeUndefined()
    await h.chat.confirm(s.id, plain.id, null, true, 'phone')
    await h.idle(s.id)
    // The helper's: only the PC.
    await h.chat.send(s.id, helper(h, 'a frog sticker'), 'phone')
    const w = await waitingIn()
    expect(w.confirm?.pcOnly).toBe(true)
    const sent = posts(h).length
    await expect(h.chat.confirm(s.id, w.id, null, true, 'phone')).rejects.toThrow(/Only the PC/)
    expect((await h.messages(s.id)).find((m) => m.id === w.id)!.status).toBe('waiting')
    expect(posts(h).length).toBe(sent)
    await h.chat.confirm(s.id, w.id, null, true)
    expect(reply(await h.idle(s.id)).status).toBe('done')
    // Retry from the phone: only the PC can OK it too.
    h.settings.spending.askAboveUsd = 100
    const a = await failedHelper(h, s.id, 'phone')
    h.settings.spending.askAboveUsd = 0
    const tried = posts(h).length
    await h.chat.retry(s.id, a.id, 'phone')
    const asked = (await h.messages(s.id)).find((m) => m.id === a.id)!
    expect(asked.confirm?.pcOnly).toBe(true)
    await expect(h.chat.confirmRetry(s.id, a.id, true, 'phone')).rejects.toThrow(/Only the PC/)
    expect(posts(h).length).toBe(tried)
  })
})

describe('a mask or markup file', () => {
  it('is never attached as an image: refused (PC and phone, any mode), nothing sent', async () => {
    h = await chatHarness('r14b-layers')
    h.key.value = OK_KEY
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(64, 48), 'p.png')).asset
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    const markup = await h.uploads.saveLayer('markup', up.id, markupPng(64, 48))
    const tries: Draft[] = [
      helper(h, 'a frog', { attachments: [{ assetId: markup.id, role: 'reference' }] }),
      helper(h, 'a frog', { attachments: [{ assetId: mask.id, role: 'edit' }] }),
      helper(h, 'a frog', {
        attachments: [{ assetId: up.id, role: 'reference', sendAssetId: markup.id }]
      }),
      h.draft('a frog', { attachments: [{ assetId: markup.id, role: 'reference' }] }),
      h.draft('a frog', {
        mode: 'direct',
        attachments: [{ assetId: mask.id, role: 'reference' }]
      })
    ]
    for (const d of tries) {
      expect((await h.chat.estimate(s.id, d)).inputProblem).toMatch(/mask or markup/)
      for (const origin of [undefined, 'phone'] as const)
        await expect(h.chat.send(s.id, d, origin)).rejects.toThrow(/mask or markup/)
    }
    expect(await h.messages(s.id)).toEqual([])
    expect(posts(h)).toEqual([])
    expect(h.fake.responses.bodies.filter((b) => b.path.startsWith('/v1/images'))).toEqual([])
  })
})

describe('Try again on a Prompt card', () => {
  it('is one at a time per helper reply: a second one is refused, a later one goes', async () => {
    h = await chatHarness('r14b-again')
    h.key.value = OK_KEY
    const s = h.chat.createSession()
    await h.chat.send(s.id, helper(h, 'a frog sticker'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const again = helper(h, 'a frog sticker', { again: a.id })
    // A double-click: both reach the app at once.
    const both = await Promise.allSettled([h.chat.send(s.id, again), h.chat.send(s.id, again)])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    const refused = both.find((r) => r.status === 'rejected') as PromiseRejectedResult
    expect(String(refused.reason)).toMatch(/already being written again/)
    let ms = await h.idle(s.id)
    expect(ms.filter((m) => m.role === 'user')).toHaveLength(2)
    expect(posts(h)).toHaveLength(2)
    // Once its answer is back, another Try again goes.
    await h.chat.send(s.id, again)
    ms = await h.idle(s.id)
    expect(ms.filter((m) => m.role === 'user')).toHaveLength(3)
    expect(posts(h)).toHaveLength(3)
    // Only a helper message is a Try again.
    await expect(
      h.chat.send(s.id, h.draft('a frog', { mode: 'general', again: a.id }))
    ).rejects.toThrow(/prompt helper/)
  })
})

describe('a template saved from the composer', () => {
  it('keeps a mask painted on the copy that went, with that copy as its image', async () => {
    h = await chatHarness('r14b-template')
    const up = (await h.uploads.add(photo(64, 48), 'p.png')).asset
    const small = (await h.uploads.addCopy(up.id, photo(32, 24, { seed: 3 }), ['smaller'])).asset
    const mask = await h.uploads.saveLayer('mask', small.id, maskPng(32, 24))
    const p = h.chat.savePreset({
      name: 'Template',
      text: '',
      position: 'after',
      projectId: null,
      references: [{ assetId: up.id, role: 'edit', maskId: mask.id }]
    })
    expect(p.references).toEqual([{ assetId: small.id, role: 'edit', maskId: mask.id }])
    // Painted on the image itself: unchanged.
    const own = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    const q = h.chat.savePreset({
      name: 'Own',
      text: '',
      position: 'after',
      projectId: null,
      references: [{ assetId: up.id, role: 'edit', maskId: own.id }]
    })
    expect(q.references).toEqual([{ assetId: up.id, role: 'edit', maskId: own.id }])
    // Another image's mask isn't kept.
    const other = (await h.uploads.add(photo(64, 48, { seed: 9 }), 'o.png')).asset
    const r = h.chat.savePreset({
      name: 'Other',
      text: '',
      position: 'after',
      projectId: null,
      references: [{ assetId: other.id, role: 'edit', maskId: own.id }]
    })
    expect(r.references).toEqual([{ assetId: other.id, role: 'edit' }])
  })
})

describe('a queued prompt from the helper', () => {
  it('is recorded as changed when you change it while it waits (and as the helper’s when you change it back)', async () => {
    h = await chatHarness('r14b-edit-queued')
    h.key.value = OK_KEY
    const s = h.chat.createSession()
    await h.chat.send(s.id, helper(h, 'a frog sticker'))
    const a = reply(await h.idle(s.id))
    const prompt = splitHelperReply(a.text).prompt
    // Over your limit: the Direct message waits for your OK.
    h.settings.spending.askAboveUsd = 0
    const m = await h.chat.send(
      s.id,
      h.draft(prompt, {
        mode: 'direct',
        imageModel: { provider: 'openai', model: 'gpt-image-2.6-flare' },
        promptBy: a.id
      })
    )
    await expect
      .poll(async () => (await h!.messages(s.id)).find((x) => x.id === m.id)?.status)
      .toBe('waiting')
    const by = async () => (await h!.messages(s.id)).find((x) => x.id === m.id)!.promptBy
    expect((await by())?.edited).toBe(false)
    await h.chat.editQueued(s.id, m.id, `${prompt} at night`)
    expect(await by()).toMatchObject({ messageId: a.id, edited: true })
    await h.chat.editQueued(s.id, m.id, prompt)
    expect((await by())?.edited).toBe(false)
  })
})

describe('round 2: a mask or markup is only ever a layer', () => {
  it('is never copied, and a copy made before is never attached or loaded as an image', async () => {
    h = await chatHarness('r14b2-copies')
    h.key.value = OK_KEY
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(64, 48), 'p.png')).asset
    const mask = await h.uploads.saveLayer('mask', up.id, maskPng(64, 48))
    const markup = await h.uploads.saveLayer('markup', up.id, markupPng(64, 48))
    // The PC's and the phone's copy paths refuse a layer as their source.
    await expect(h.uploads.addCopy(mask.id, maskPng(64, 48), ['png'])).rejects.toThrow(
      /can’t be copied/
    )
    await expect(h.uploads.withoutLocation(markup.id)).rejects.toThrow(/can’t be copied/)
    // A copy an older build made: an ordinary upload record, made from the mask.
    h.db.assets.put({
      ...up,
      id: 'legacy-copy',
      path: mask.path,
      source: 'upload',
      derivedFrom: { assetId: mask.id, changes: ['png'] }
    })
    for (const d of [
      helper(h, 'a frog', { attachments: [{ assetId: 'legacy-copy', role: 'reference' }] }),
      h.draft('a frog', { attachments: [{ assetId: 'legacy-copy', role: 'reference' }] })
    ])
      for (const origin of [undefined, 'phone'] as const)
        await expect(h.chat.send(s.id, d, origin)).rejects.toThrow(/mask or markup/)
    // Every image a request loads comes through bytesOf: never a layer, nor a copy of one.
    for (const id of [mask.id, markup.id, 'legacy-copy'])
      await expect(h.images.bytesOf(id)).rejects.toThrow(/never sent as an image/)
    // As the layer of the edit it goes with (and the mask editor), it's read.
    expect((await h.images.layerBytesOf(mask.id))?.bytes.length).toBeGreaterThan(0)
    await expect(h.images.layerBytesOf(up.id)).rejects.toThrow(/isn’t a mask or markup/)
    expect(posts(h)).toEqual([])
  })

  it('a layer already in a chat’s history is never sent (the helper’s request fails first)', async () => {
    h = await chatHarness('r14b2-history')
    h.key.value = OK_KEY
    const s = h.chat.createSession()
    const up = (await h.uploads.add(photo(32, 32, { seed: 7 }), 'old.png')).asset
    await h.chat.send(
      s.id,
      h.draft('look', { mode: 'general', attachments: [{ assetId: up.id, role: 'reference' }] })
    )
    expect(reply(await h.idle(s.id)).status).toBe('done')
    // As if an older build had saved a markup layer as that ordinary attachment.
    const other = (await h.uploads.add(photo(32, 32, { seed: 8 }), 'o.png')).asset
    h.db.assets.put({ ...up, source: 'markup', layerFor: other.id })
    const layer = Buffer.from((await h.images.layerBytesOf(up.id))!.bytes).toString('base64')
    const before = posts(h).length
    await h.chat.send(s.id, helper(h, 'a frog sticker'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error?.message ?? '').toMatch(/never sent as an image/)
    expect(posts(h).length).toBe(before)
    // (The first message sent it while it was still an ordinary image.)
    expect(JSON.stringify(posts(h).slice(before))).not.toContain(layer.slice(0, 200))
  })
})

describe('round 2: Try again after one was cut off', () => {
  it('is refused while that one may have been charged: its own Retry sends it (and asks first)', async () => {
    h = await chatHarness(
      'r14b2-again-cut',
      { spending: { askAboveUsd: 100 } },
      { timing: { stopIdWaitMs: 2_000, closeWaitMs: 300, cancelRetryMs: [0, 10, 10] } }
    )
    h.key.value = OK_KEY
    const s = h.chat.createSession()
    await h.chat.send(s.id, helper(h, 'a frog sticker'))
    const r = reply(await h.idle(s.id))
    expect(r.status).toBe('done')
    // Try again reaches the provider; the app closes before its answer.
    h.key.value = 'sk-fake-stuck_id-againagain0123'
    const sent = posts(h).length
    await h.chat.send(s.id, helper(h, 'a frog sticker', { again: r.id }))
    await vi.waitFor(() => {
      if (posts(h!).length === sent) throw new Error('not yet')
    })
    await h.restart({ kill: true })
    await h.chat.recover()
    h.key.value = OK_KEY
    const cut = reply(await h.messages(s.id))
    expect(cut.status).toBe('interrupted')
    expect(cut.charged).toBe('maybe')
    // Try again on the first card: refused, nothing sent.
    const now = posts(h).length
    await expect(h.chat.send(s.id, helper(h, 'a frog sticker', { again: r.id }))).rejects.toThrow(
      /may have been charged: use Retry/
    )
    expect(posts(h).length).toBe(now)
    // Its own Retry asks first (it may charge again).
    await h.chat.retry(s.id, cut.id)
    expect((await h.messages(s.id)).find((m) => m.id === cut.id)!.confirm?.reason).toBe(
      'may-charge-again'
    )
    expect(posts(h).length).toBe(now)
  })
})
