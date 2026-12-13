// PR #34 review (Phase 14b), with the fake servers only (never a real API):
//  - the queue and Retry gate a helper message at the helper's own estimate
//    (as shown): its instructions and every chat image;
//  - a helper message's OK is given on the PC only, whatever Settings → Phone
//    & remote says;
//  - one Try again per helper reply at a time (the app refuses a second);
//  - changing a queued "Use in Direct" prompt records it as changed.
// Round 2: a Try again that stopped unfinished and may have been charged is
// sent again only with its own Retry (which asks).
// Round 4: templates move to 14c; an older preset saves with every image (as
// a reference) and its skills. (The attachment checks are 1.5.0's again.)
// (What was sent's numbering of uses and notes: tests/renderer-lib.test.ts.)

import { afterEach, describe, expect, it } from 'vitest'
import type { Draft, Message } from '../src/shared/chat'
import type { StylePreset } from '../src/shared/entities'
import { checkPresetInput, type PresetInput } from '../src/main/chat/validate'
import { splitHelperReply } from '../src/shared/prompt-helper'
import { chatHarness, type ChatHarness } from './chat-harness'
import { maskPng, photo } from './edit-fixtures'
import { harnessChanged, until } from './until'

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
    await until(
      "(await h!.messages(sid)).find((m) => m.status === 'waiting').toBeTruthy()",
      async () => expect((await h!.messages(sid)).find((m) => m.status === 'waiting')).toBeTruthy(),
      harnessChanged(h!)
    )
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
      await until(
        "(await h!.messages(s.id)).find((m) => m.status === 'waiting').toBeTruthy()",
        async () =>
          expect((await h!.messages(s.id)).find((m) => m.status === 'waiting')).toBeTruthy(),
        harnessChanged(h!)
      )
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

describe('presets keep their images and skills (round 4: templates move to 14c)', () => {
  it('an older preset with a template and its mask saves with every image (each a reference) and its skills', async () => {
    h = await chatHarness('r14b-old-preset')
    const up = (await h.uploads.add(photo(64, 48), 'p.png')).asset
    const small = (await h.uploads.addCopy(up.id, photo(32, 24, { seed: 3 }), ['smaller'])).asset
    const mask = await h.uploads.saveLayer('mask', small.id, maskPng(32, 24))
    const other = (await h.uploads.add(photo(64, 48, { seed: 9 }), 'o.png')).asset
    // As a 14b build before this one saved it: a template (role, mask, copy)
    // whose image was the copy the mask was painted on, and a reference.
    const old = {
      id: 'pr-old',
      name: 'Frame',
      projectId: null,
      text: 'paint only the window',
      position: 'after' as const,
      options: { skills: ['exact-text'] },
      references: [
        {
          assetId: small.id,
          role: 'edit',
          maskId: mask.id,
          sendAssetId: small.id,
          note: 'the window'
        },
        { assetId: other.id, purpose: 'style' }
      ],
      order: 0,
      createdAt: 1,
      updatedAt: 1
    }
    h.db.presets.put(old as unknown as StylePreset)
    // The editor sends it back as it loaded it, renamed: the old fields are
    // dropped, never an image or a skill.
    const p = h.chat.savePreset(
      checkPresetInput({
        id: old.id,
        name: 'Frame 2',
        projectId: null,
        text: old.text,
        position: old.position,
        options: old.options,
        references: old.references
      })
    )
    expect(p.references).toEqual([
      { assetId: small.id, note: 'the window' },
      { assetId: other.id, purpose: 'style' }
    ])
    expect(p.options?.skills).toEqual(['exact-text'])
    expect(h.db.presets.get(old.id)).toMatchObject({
      name: 'Frame 2',
      references: p.references,
      options: { skills: ['exact-text'] }
    })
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
    await until(
      "(await h!.messages(s.id)).find((x) => x.id === m.id)?.status.toBe('waiting')",
      async () =>
        expect((await h!.messages(s.id)).find((x) => x.id === m.id)?.status).toBe('waiting'),
      harnessChanged(h!)
    )
    const by = async () => (await h!.messages(s.id)).find((x) => x.id === m.id)!.promptBy
    expect((await by())?.edited).toBe(false)
    await h.chat.editQueued(s.id, m.id, `${prompt} at night`)
    expect(await by()).toMatchObject({ messageId: a.id, edited: true })
    await h.chat.editQueued(s.id, m.id, prompt)
    expect((await by())?.edited).toBe(false)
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
    await until(
      'posts(h!).length === sent → false',
      () => {
        if (posts(h!).length === sent) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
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

describe('saving a preset (final check)', () => {
  it('never drops what the save didn’t change: rename, text, options; a missing image stays', async () => {
    h = await chatHarness('r14b-preset-merge')
    const a = (await h.uploads.add(photo(32, 32, { seed: 61 }), 'a.png')).asset
    const b = (await h.uploads.add(photo(32, 32, { seed: 62 }), 'b.png')).asset
    const base = { projectId: null, position: 'after' as const }
    // Some of the options (as the schema takes them).
    const some = (o: object): PresetInput['options'] => o as PresetInput['options']
    const p0 = h.chat.savePreset({
      ...base,
      name: 'Kit',
      text: 'x',
      options: some({ image: { quality: 'high' }, skills: ['exact-text'] }),
      references: [
        { assetId: a.id, purpose: 'layout' },
        { assetId: b.id, note: 'the hat' }
      ]
    })
    // b is in the Trash for now (its record is gone until it's restored).
    h.db.assets.remove(b.id)
    // A rename that sends neither images nor options keeps both.
    const r1 = h.chat.savePreset({ ...base, id: p0.id, name: 'Kit 2', text: 'x' })
    expect(r1.references).toEqual(p0.references)
    expect(r1.options).toEqual(p0.options)
    // The editor's save (everything as shown, the missing image too), new text.
    const r2 = h.chat.savePreset({
      ...base,
      id: p0.id,
      name: 'Kit 3',
      text: 'y',
      options: some({ image: { quality: 'high' }, skills: ['exact-text'] }),
      references: p0.references
    })
    expect(r2.references).toEqual(p0.references)
    // New options without skills: the skills stay.
    const r3 = h.chat.savePreset({
      ...base,
      id: p0.id,
      name: 'Kit 3',
      text: 'y',
      options: some({ image: { quality: 'low' } })
    })
    expect(r3.options).toEqual({ image: { quality: 'low' }, skills: ['exact-text'] })
    expect(r3.references).toEqual(p0.references)
    expect(h.db.presets.get(p0.id)).toMatchObject({ name: 'Kit 3', references: p0.references })
  })
})

describe('the estimate counts uses and notes (final check)', () => {
  it('long notes raise the estimate, and the OK is asked at the threshold', async () => {
    h = await chatHarness('r14b-notes')
    h.key.value = OK_KEY
    const s = h.chat.createSession()
    const ups: { id: string }[] = []
    for (let i = 0; i < 4; i++)
      ups.push((await h.uploads.add(photo(32, 32, { seed: 70 + i }), `${i}.png`)).asset)
    const refs = (note?: string) =>
      ups.map((u) => ({
        assetId: u.id,
        role: 'reference' as const,
        purpose: 'style' as const,
        ...(note ? { note } : {})
      }))
    const draft = (note?: string) => h!.draft('look', { mode: 'general', attachments: refs(note) })
    const plain = (await h.chat.estimate(s.id, draft())).cost.usd
    const noted = (await h.chat.estimate(s.id, draft('n'.repeat(200)))).cost.usd
    expect(noted).toBeGreaterThan(plain)
    // Your limit between the two: the noted message asks first.
    h.settings.spending.askAboveUsd = (plain + noted) / 2
    await h.chat.send(s.id, draft('n'.repeat(200)))
    await until(
      "(await h!.messages(s.id)).find((m) => m.status === 'waiting').toBeTruthy()",
      async () =>
        expect((await h!.messages(s.id)).find((m) => m.status === 'waiting')).toBeTruthy(),
      harnessChanged(h!)
    )
    const waiting = (await h.messages(s.id)).find((m) => m.status === 'waiting')!
    expect(waiting.confirm?.reason).toBe('over-limit')
    expect(waiting.estimate!.usd).toBeGreaterThanOrEqual(noted)
    expect(posts(h)).toEqual([])
  })
})
