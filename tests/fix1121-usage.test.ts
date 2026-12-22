// 1.12.1, Codex round 1, item 2: an OpenAI reply without its whole usage
// (input and output tokens) counts exactly what was held for it, never $0,
// says so, and is never continued from. Round 2: however it ends (finished,
// Stop, Stop just after it finished, a restart, read back later, a failure),
// and what its image tool reported still gives its images their own cost,
// never counted twice. Fake OpenAI server only ($0).

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage } from '../src/shared/chat'
import type { JobRecord } from '../src/main/chat/jobs'
import { chatHarness, type ChatHarness } from './chat-harness'
import { chatChanged, harnessChanged, recoverWork, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!

describe('an OpenAI reply without its whole usage', () => {
  for (const scenario of ['no_usage', 'part_usage'])
    for (const cap of [true, false])
      for (const [what, options] of [
        ['with the app’s image tool', { appImageTools: true }],
        ['with OpenAI’s built-in image tool', {}]
      ] as const)
        it(`${scenario}, ${what}, the daily cap ${cap ? 'on' : 'off'}: what was held is counted`, async () => {
          h = await chatHarness(`fix1121-${scenario}`, {
            spending: { dailyCap: { enabled: cap, usd: 50 } }
          } as never)
          h.key.value = `sk-fake-${scenario}-fix1121fix1121`
          const s = h.chat.createSession()
          await h.chat.send(s.id, h.draft('Make a picture of a cat', options as never))
          const a = reply(await h.idle(s.id))
          expect(a.status).toBe('done')
          const jobs = h.jobs.forMessage(a.id).filter((j) => j.op === 'chat')
          expect(jobs.length).toBeGreaterThan(0)
          for (const j of jobs) {
            expect(j.hold).toBeGreaterThan(0)
            expect(j.settle?.cost.usd).toBeCloseTo(j.hold!, 10)
            expect(j.settle?.cost.estimated).toBe(true)
          }
          const chat = jobs.reduce((n, j) => n + j.hold!, 0)
          expect(a.cost!.usd).toBeGreaterThanOrEqual(chat - 1e-9)
          expect(h.spend.today().spent).toBeCloseTo(a.cost!.usd, 8)
          expect(h.spend.today().reserved).toBe(0)
          expect((a.notices ?? []).join(' ')).toMatch(/didn’t report what this reply used/)
          // A later step isn't continued from it.
          for (const b of h.fake.responses.bodies.filter((x) => x.path === '/v1/responses'))
            expect(b.body.previous_response_id).toBeUndefined()
        })
})

const CAP = { spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } } } as never
const FAST = { stopIdWaitMs: 2_000, closeWaitMs: 2_000, cancelRetryMs: [0, 10, 10] }
const SAID = 'OpenAI didn’t report what this reply used, so what was held for it is counted.'
const jobOf = (a: Message): JobRecord => h!.jobs.forMessage(a.id).find((j) => j.op === 'chat')!
/** All that was held when it was sent. */
const fullOf = (j: JobRecord): number =>
  j.holdParts!.fixed + j.holdParts!.perToken * j.holdParts!.tokens + j.holdParts!.image

/** Send, and wait until its text streams (it stays under way: nothing more comes until it's let go). */
async function underWay(scenario: string, settings: never = CAP): Promise<string> {
  h = await chatHarness(`fix1121-exit-${scenario}`, settings, { timing: FAST } as never)
  h.key.value = `sk-fake-${scenario}-fix1121fix1121`
  h.fake.responses.holdAt = 'text'
  const s = h.chat.createSession()
  await h.chat.send(s.id, h.draft('hello there, tell me about kites please'))
  await until(
    'its text',
    async () => !!reply(await h!.messages(s.id))?.text,
    chatChanged(h.chat, s.id)
  )
  // OpenAI never says what this one used.
  for (const r of h.fake.responses.stored.values()) r.final.usage = null
  return s.id
}

/** Counted once at what's held for it, said on the reply, nothing held, and the next message goes whole. */
async function settledAtHold(sid: string): Promise<JobRecord> {
  const a = reply(await h!.messages(sid))
  const j = jobOf(a)
  expect(j.maybeCharged).toBeUndefined()
  expect(j.hold!).toBeGreaterThan(0)
  expect(j.settle?.cost.usd).toBeCloseTo(j.hold!, 9)
  expect(a.cost?.usd).toBeCloseTo(j.hold!, 9)
  expect(a.costJobs).toEqual([j.id])
  expect((a.notices ?? []).filter((n) => n === SAID)).toHaveLength(1)
  expect(h!.spend.today().spent).toBeCloseTo(j.hold!, 9)
  expect(h!.spend.today().reserved).toBe(0)
  h!.fake.responses.holdAt = null
  h!.key.value = 'sk-fake-ok-fix1121fix1121ok'
  await h!.chat.send(sid, h!.draft('And now?'))
  await h!.idle(sid)
  const last = h!.fake.responses.bodies.filter((b) => b.path === '/v1/responses').at(-1)!
  expect(JSON.stringify(last.body.input)).toContain('And now?')
  expect(last.body.previous_response_id).toBeUndefined()
  return j
}

describe('every way it can end (the daily cap on)', () => {
  it('Stop cut it off: what it can have cost by then (0.6.1)', async () => {
    const sid = await underWay('slow_stream')
    await h!.chat.stop(sid)
    await h!.idle(sid)
    const j = await settledAtHold(sid)
    expect(j.hold!).toBeLessThan(fullOf(j))
  })

  it('Stop just after it had finished there: its whole hold', async () => {
    const sid = await underWay('cancel_done')
    await h!.chat.stop(sid)
    await h!.idle(sid)
    const j = await settledAtHold(sid)
    expect(j.hold!).toBeCloseTo(fullOf(j), 9)
  })

  it('a failure after it reached OpenAI: its whole hold', async () => {
    h = await chatHarness('fix1121-exit-fail', CAP)
    h.key.value = 'sk-fake-fail_stream-fix1121fix1121'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('hello there'))
    expect(reply(await h.idle(s.id)).status).toBe('failed')
    const j = await settledAtHold(s.id)
    expect(j.hold!).toBeCloseTo(fullOf(j), 9)
  })

  it('a restart, picked up by its id and finished: its whole hold', async () => {
    const sid = await underWay('slow_stream')
    await h!.restart({ kill: true })
    h!.fake.responses.holdAt = null
    const work = recoverWork(h!.chat)
    await h!.chat.recover()
    await work.ended('the reply picked up again', 2)
    expect(reply(await h!.messages(sid)).status).toBe('done')
    const j = await settledAtHold(sid)
    expect(j.hold!).toBeCloseTo(fullOf(j), 9)
  })

  it('a restart with nothing to read back (resumable replies off): what it can have cost by the quit', async () => {
    const sid = await underWay('slow_stream', {
      ...(CAP as object),
      advanced: { resumableChats: false }
    } as never)
    await h!.restart()
    await h!.chat.recover()
    expect(reply(await h!.messages(sid)).status).toBe('interrupted')
    await settledAtHold(sid)
  })

  it('a Stop whose end is only confirmed at the next start: counted then, once', async () => {
    const sid = await underWay('cancel_lag')
    await h!.chat.stop(sid)
    await h!.idle(sid)
    const before = jobOf(reply(await h!.messages(sid)))
    // It may still be running there: not settled yet, its hold stays.
    expect(before).toMatchObject({ cancelPending: true, maybeCharged: true })
    expect(h!.spend.today().spent).toBe(0)
    for (const r of h!.fake.responses.stored.values()) {
      r.final.usage = null
      delete r.usageOnCancel
    }
    await h!.restart()
    await h!.chat.recover()
    await until(
      'it’s settled',
      () => !!h!.jobs.get(before.id)?.settle && !h!.jobs.get(before.id)?.cancelPending,
      harnessChanged(h!)
    )
    await settledAtHold(sid)
  })
})

describe('its image tool’s own usage, with the chat’s missing', () => {
  const image = (a: Message): ReplyImage =>
    (a.items ?? []).find((i): i is ReplyImage => i.type === 'image' && i.status === 'done')!

  it('finished: the image has its cost (gallery, exports), the message only what was held', async () => {
    h = await chatHarness('fix1121-image-cost')
    h.key.value = 'sk-fake-part_usage-fix1121fix1121'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat'))
    const a = reply(await h.idle(s.id))
    const asset = h.db.assets.get(image(a).assetId!)!
    expect(asset.costUsd).toBeGreaterThan(0)
    expect(asset.cost!.lines.every((l) => l.category === 'image')).toBe(true)
    expect(asset.cost!.lines.some((l) => l.unit === 'image_output_token')).toBe(true)
    expect(a.cost!.usd).toBeCloseTo(jobOf(a).hold!, 9)
    expect(h.spend.today().spent).toBeCloseTo(jobOf(a).hold!, 9)
  })

  it('stopped after its image was made: the image is saved with its cost, counted once', async () => {
    h = await chatHarness('fix1121-image-stop', {}, { timing: FAST } as never)
    h.key.value = 'sk-fake-slow_usage-fix1121fix1121'
    h.fake.responses.holdAt = 'text'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Draw a red kite over the sea, please'))
    await until(
      'its text',
      async () => !!reply(await h!.messages(s.id))?.text,
      chatChanged(h.chat, s.id)
    )
    for (const r of h.fake.responses.stored.values()) r.final.usage = null
    await h.chat.stop(s.id)
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('stopped')
    expect(h.db.assets.get(image(a).assetId!)!.costUsd).toBeGreaterThan(0)
    const j = jobOf(a)
    expect(j.settle?.cost.usd).toBeCloseTo(j.hold!, 9)
    expect(a.cost!.usd).toBeCloseTo(j.hold!, 9)
    expect(h.spend.today().spent).toBeCloseTo(j.hold!, 9)
    expect(h.spend.today().reserved).toBe(0)
  })
})
