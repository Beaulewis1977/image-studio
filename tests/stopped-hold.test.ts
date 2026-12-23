// A chat reply you stop (or one the app closes on) holds only what it can have
// cost against the daily cap and budgets: its input, the output tokens it can
// have made by then (the text that came, or the seconds it ran at the app's
// safety rate, whichever is more), and its built-in image only if one started.
// Not its whole worst case until midnight. When OpenAI reports what a stopped
// response really cost, that counts and the rest goes.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '../src/shared/types'
import type { Cost } from '../src/shared/providers/types'
import { PaidWork, stoppedHold, MAX_TOKENS_PER_SECOND } from '../src/main/chat/paid-work'
import { SpendLedger } from '../src/main/chat/spend'
import type { HoldParts, JobRecord } from '../src/main/chat/jobs'
import { endedChat } from '../src/main/providers/openai/responses'
import type { OpenAIClient } from '../src/main/providers/openai/client'
import { chatHarness, GEMINI_CHAT, GEMINI_IMAGE, type ChatHarness } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'
import { harnessChanged, pushed, recoverWork, until } from './until'

let h: ChatHarness | undefined
let dir: string | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
  if (dir) await removeTemp(dir)
  dir = undefined
})

const PARTS: HoldParts = { fixed: 0.002, perToken: 0.00001, tokens: 64_000, image: 0.05 }
const FULL = PARTS.fixed + PARTS.perToken * PARTS.tokens + PARTS.image

describe('what a stopped round can have cost', () => {
  it('its input, the tokens it can have made by then, and its image only if one started', () => {
    // Stopped 3 s in, 200 bytes of text: 6,000 tokens at most (the time bound is more).
    const p = { endedAt: 3_000, outBytes: 200, image: false }
    expect(stoppedHold(FULL, 0, PARTS, p)).toBeCloseTo(0.002 + 3 * MAX_TOKENS_PER_SECOND * 1e-5, 9)
    // An image that started is held.
    expect(stoppedHold(FULL, 0, PARTS, { ...p, image: true })).toBeCloseTo(0.002 + 0.06 + 0.05, 9)
    // More text than the time bound: the text counts (a token is at least a byte).
    expect(
      stoppedHold(FULL, 0, PARTS, { endedAt: 100, outBytes: 5_000, image: false })
    ).toBeCloseTo(0.002 + 5_000 * 1e-5, 9)
    // Never more than it was allowed (a long run holds its whole bound).
    expect(stoppedHold(FULL, 0, PARTS, { endedAt: 600_000, outBytes: 0, image: true })).toBeCloseTo(
      FULL,
      9
    )
  })

  it('without its parts or its progress (an older entry, a crash) it holds everything', () => {
    expect(stoppedHold(FULL, 0, undefined, { endedAt: 1, outBytes: 0, image: false })).toBe(FULL)
    expect(stoppedHold(FULL, 0, PARTS, undefined)).toBe(FULL)
  })

  it('claimChat gives its hold in parts that add up to what it held', async () => {
    dir = await makeTemp('stop-parts')
    const spend = new SpendLedger(SpendLedger.pathIn(dir), () => [dir!])
    const settings: AppSettings = {
      ...structuredClone(DEFAULT_SETTINGS),
      spending: { ...DEFAULT_SETTINGS.spending, dailyCap: { enabled: true, usd: 5 } }
    }
    const paid = new PaidWork(
      { settings: () => settings, spend, jobs: {} as never, db: {} as never },
      { patch: () => undefined, saveSession: () => undefined, now: () => Date.now() }
    )
    const est = {
      lines: [
        { category: 'chat', unit: 'input_token', quantity: 2000, usd: 0.004 },
        { category: 'chat', unit: 'output_token', quantity: 1, usd: 0.00001 }
      ],
      usd: 0.00401,
      unknown: false
    } as Cost
    const r = paid.claimChat('k', est, est, 128_000)
    expect(r.parts).toBeDefined()
    const sum = r.parts!.fixed + r.parts!.perToken * r.parts!.tokens + r.parts!.image
    expect(sum).toBeCloseTo(r.held!, 9)
    expect(r.parts!.tokens).toBe(128_000)
    // With the cap off: the estimate, with the built-in image apart.
    settings.spending = { ...settings.spending, dailyCap: { enabled: false, usd: 5 } }
    const withImage = {
      lines: [
        { category: 'chat', unit: 'input_token', quantity: 2000, usd: 0.004 },
        { category: 'chat', unit: 'output_token', quantity: 800, usd: 0.008 },
        { category: 'image', unit: 'image_output_token', quantity: 1000, usd: 0.04 }
      ],
      usd: 0.052,
      unknown: false
    } as Cost
    const off = paid.claimChat('k', withImage, null, 128_000)
    expect(off.parts).toMatchObject({ tokens: 800, image: 0.04 })
    expect(off.parts!.fixed).toBeCloseTo(0.004, 9)
  })
})

/** The chat round's journal entry for a reply. */
const roundOf = (x: ChatHarness, asstId: string): JobRecord | undefined =>
  x.jobs.forMessage(asstId).find((j) => j.op === 'chat')

/**
 * Send, wait until text streams (or, `at` 'image', until `until` says so),
 * then press Stop. The fake OpenAI server sends nothing more from that point
 * until the Stop has gone through (cancelled, or its connection closed): on a
 * busy machine the reply could otherwise finish before the Stop lands (it
 * writes its mark to disk first), and then nothing is stopped (review of
 * PR #44: stopped-hold.test.ts:341).
 */
async function sendAndStop(
  x: ChatHarness,
  text: string,
  until: (m: { text: string; items?: { type: string }[] }) => boolean = (m) => m.text.length > 0,
  at: 'text' | 'image' = 'text'
): Promise<{ sid: string; asstId: string }> {
  x.fake.responses.holdAt = at
  const s = x.chat.createSession()
  const user = await x.chat.send(s.id, x.draft(text))
  let asstId = ''
  // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
  await vi.waitFor(
    async () => {
      const a = (await x.messages(s.id)).find((m) => m.replyTo === user.id)
      if (!a || !until(a)) throw new Error('not yet')
      asstId = a.id
    },
    { timeout: 10_000, interval: 10 }
  )
  await x.chat.stop(s.id)
  await x.idle(s.id)
  x.fake.responses.holdAt = null
  return { sid: s.id, asstId }
}

const fullOf = (j: JobRecord): number => {
  const p = j.holdParts!
  return p.fixed + p.perToken * p.tokens + p.image
}

/**
 * What a stopped round holds, from what the app wrote down: its input, and
 * the output it can have made between being sent (`createdAt`) and stopping
 * (`progress.endedAt`) at MAX_TOKENS_PER_SECOND, or the text that came if
 * that's more (never more than its bound), and its image only if one started.
 */
const stoppedAmount = (j: JobRecord): number => {
  const p = j.holdParts!
  const g = j.progress!
  const seconds = (g.endedAt - j.createdAt) / 1000
  const made = Math.max(Math.ceil(g.outBytes), Math.ceil(seconds * MAX_TOKENS_PER_SECOND))
  return p.fixed + p.perToken * Math.min(p.tokens, made) + (g.image ? p.image : 0)
}

describe('a stopped reply lets go of what it can’t have cost', () => {
  it('Gemini (Phase 9a review): a stopped stream keeps its whole hold (nothing to cancel or read back)', async () => {
    h = await chatHarness('stop-gemini', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } },
      advanced: { ...DEFAULT_SETTINGS.advanced, resumableChats: false }
    })
    // Google holds the request: nothing has streamed when it's stopped.
    h.gemini.hold()
    const s = h.chat.createSession()
    const user = await h.chat.send(
      s.id,
      h.draft('hello there', { chatModel: GEMINI_CHAT, imageModel: GEMINI_IMAGE })
    )
    let asstId = ''
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const a = (await h!.messages(s.id)).find((m) => m.replyTo === user.id)
        if (!a || !h!.gemini.calls.some((c) => c.path === '/v1beta/interactions'))
          throw new Error('not yet')
        asstId = a.id
      },
      { timeout: 10_000, interval: 10 }
    )
    await h.chat.stop(s.id)
    await h.idle(s.id)
    const job = roundOf(h, asstId)!
    expect(job.maybeCharged).toBe(true)
    // Not cut down to what a few seconds of visible text could cost.
    expect(job.hold!).toBeCloseTo(fullOf(job), 9)
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
    h.gemini.release()
  })

  it('with the daily cap on, a stop holds a few seconds’ worth, not the whole output bound', async () => {
    h = await chatHarness('stop-cap', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } },
      advanced: { ...DEFAULT_SETTINGS.advanced, resumableChats: false }
    })
    h.key.value = 'sk-fake-slow_stream-chattestchat2'
    const { asstId } = await sendAndStop(h, 'hello there, tell me about kites please')
    const job = roundOf(h, asstId)!
    expect(job.state).toBe('cancelled')
    expect(job.maybeCharged).toBe(true)
    expect(job.progress).toMatchObject({ image: false })
    expect(job.progress!.outBytes).toBeGreaterThan(0)
    const full = fullOf(job)
    // What it can have made by the time it stopped (the times the app wrote
    // down; a busy machine makes it run longer, and hold more), not its bound.
    expect(job.hold!).toBeCloseTo(stoppedAmount(job), 9)
    expect(job.hold!).toBeLessThan(full)
    // What stays held today is the stopped amount (and nothing else).
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
    expect(h.spend.today().reserved).toBeGreaterThan(0)
    // The next start holds the same (not the whole bound again).
    await h.restart()
    await h.chat.recover()
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
  })

  it('a background reply is cancelled first; OpenAI reports no usage, so the stopped amount stays', async () => {
    h = await chatHarness('stop-bg', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    h.key.value = 'sk-fake-slow_stream-chattestchat2'
    const { asstId } = await sendAndStop(h, 'hello there, tell me about kites please')
    const job = roundOf(h, asstId)!
    const paths = h.fake.calls.map((c) => `${c.method} ${c.path.replace(/resp_\w+/, 'ID')}`)
    expect(paths).toContain('POST /v1/responses/ID/cancel')
    expect(paths).toContain('GET /v1/responses/ID')
    expect(job.maybeCharged).toBe(true)
    expect(job.hold!).toBeCloseTo(stoppedAmount(job), 9)
    expect(job.hold!).toBeLessThan(fullOf(job))
    expect(h.spend.today()).toMatchObject({ spent: 0 })
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
    // Asked again at the next start: still no usage, so the hold stays.
    await h.restart()
    const work = recoverWork(h.chat)
    await h.chat.recover()
    await until(
      "const gets = h!.fake.calls.filter((c) => c.method === 'GET' && /resp_/.test(c.path)) gets.length < 2 → false",
      () => {
        const gets = h!.fake.calls.filter((c) => c.method === 'GET' && /resp_/.test(c.path))
        if (gets.length < 2) throw new Error('not asked yet')
      },
      harnessChanged(h!)
    )
    // Its answer has been dealt with (the fake records a request before it answers).
    await work.ended('every check the restart started')
    expect(roundOf(h, asstId)!.maybeCharged).toBe(true)
    expect(h.spend.today().spent).toBe(0)
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
  })

  it('when OpenAI reports what a stopped response cost, that counts and its hold goes', async () => {
    h = await chatHarness('stop-usage', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    h.key.value = 'sk-fake-slow_usage-chattestchat2'
    const { sid, asstId } = await sendAndStop(h, 'hello there, tell me about kites please')
    const job = roundOf(h, asstId)!
    expect(job.maybeCharged).toBeUndefined()
    expect(job.settle?.cost.usd).toBeGreaterThan(0)
    expect(h.spend.today().spent).toBeCloseTo(job.settle!.cost.usd, 9)
    expect(h.spend.today().reserved).toBe(0)
    const a = (await h.messages(sid)).find((m) => m.id === asstId)!
    expect(a.status).toBe('stopped')
    expect(a.costJobs).toContain(job.id)
    // Counted once: a restart doesn't count it again or hold it again.
    await h.restart()
    await h.chat.recover()
    expect(h.spend.today().spent).toBeCloseTo(job.settle!.cost.usd, 9)
    expect(h.spend.today().reserved).toBe(0)
  })

  it('the built-in image is held only once its call has started', async () => {
    h = await chatHarness('stop-image', {
      advanced: { ...DEFAULT_SETTINGS.advanced, resumableChats: false }
    })
    h.key.value = 'sk-fake-slow_stream-chattestchat2'
    // Stopped while the text streams (the image call comes after it).
    const before = await sendAndStop(h, 'Draw a kite over the sea at sunset with gulls')
    const early = roundOf(h, before.asstId)!
    expect(early.holdParts!.image).toBeGreaterThan(0)
    expect(early.progress!.image).toBe(false)
    expect(early.hold!).toBeLessThanOrEqual(fullOf(early) - early.holdParts!.image + 1e-12)
    // Stopped once the image call started: its image stays held.
    const after = await sendAndStop(
      h,
      'Draw a kite over the sea at sunset with gulls',
      (m) => (m.items ?? []).some((i) => i.type === 'image'),
      'image'
    )
    const late = roundOf(h, after.asstId)!
    expect(late.progress!.image).toBe(true)
    expect(late.hold!).toBeGreaterThanOrEqual(late.holdParts!.image)
    expect(h.spend.today().reserved).toBeCloseTo(early.hold! + late.hold!, 9)
  })

  it('a reply the app closes on mid-stream holds what it can have cost at the next start', async () => {
    h = await chatHarness('stop-quit', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } },
      advanced: { ...DEFAULT_SETTINGS.advanced, resumableChats: false }
    })
    h.key.value = 'sk-fake-slow_stream-chattestchat2'
    const s = h.chat.createSession()
    const user = await h.chat.send(s.id, h.draft('hello there, tell me about kites please'))
    let asstId = ''
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const a = (await h!.messages(s.id)).find((m) => m.replyTo === user.id)
        if (!a?.text) throw new Error('not yet')
        asstId = a.id
      },
      { timeout: 10_000, interval: 10 }
    )
    await h.restart()
    expect(roundOf(h, asstId)?.progress).toBeDefined()
    await h.chat.recover()
    await until(
      "const j = roundOf(h!, asstId) !j || j.state === 'running' || j.state === 'unknown' → false",
      () => {
        const j = roundOf(h!, asstId)
        if (!j || j.state === 'running' || j.state === 'unknown') throw new Error('still open')
      },
      harnessChanged(h!)
    )
    const job = roundOf(h, asstId)!
    expect(job.maybeCharged).toBe(true)
    expect(job.hold!).toBeCloseTo(stoppedAmount(job), 9)
    expect(job.hold!).toBeLessThan(fullOf(job))
    await until(
      'Math.abs(h!.spend.today().reserved - job.hold!) > 1e-9 → false',
      () => {
        if (Math.abs(h!.spend.today().reserved - job.hold!) > 1e-9) throw new Error('not yet')
      },
      harnessChanged(h!)
    )
  })

  it('a request that doesn’t stream holds its image (it can’t be seen starting)', async () => {
    h = await chatHarness('stop-nostream', {
      advanced: { ...DEFAULT_SETTINGS.advanced, resumableChats: false }
    })
    // GPT-5.5 Pro doesn't stream: nothing arrives until it's done (slow: 3 s).
    h.key.value = 'sk-fake-slow-chattestchat2'
    const s = h.chat.createSession()
    const user = await h.chat.send(
      s.id,
      h.draft('Draw a kite over the sea', {
        chatModel: { provider: 'openai', model: 'gpt-5.5-pro' }
      })
    )
    let asstId = ''
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const a = (await h!.messages(s.id)).find((m) => m.replyTo === user.id)
        if (!a || !roundOf(h!, a.id)) throw new Error('not yet')
        asstId = a.id
      },
      { timeout: 10_000, interval: 10 }
    )
    // The request is at OpenAI (a slow reply that doesn't stream) when it's stopped.
    await until(
      'the reply request at OpenAI',
      () => h!.fake.calls.some((c) => c.method === 'POST' && c.path === '/v1/responses'),
      pushed(h.fake.calls)
    )
    await h.chat.stop(s.id)
    await h.idle(s.id)
    const job = roundOf(h, asstId)!
    expect(job.holdParts!.image).toBeGreaterThan(0)
    expect(job.progress!.image).toBe(true)
    expect(job.hold!).toBeGreaterThanOrEqual(job.holdParts!.image)
  })

  it('usage that leaves out an image the stream showed starting isn’t taken as the cost', async () => {
    h = await chatHarness('stop-drop-image')
    h.key.value = 'sk-fake-slow_drop_image-chattestchat2'
    const { asstId } = await sendAndStop(
      h,
      'Draw a kite over the sea at sunset with gulls',
      (m) => (m.items ?? []).some((i) => i.type === 'image'),
      'image'
    )
    const job = roundOf(h, asstId)!
    // OpenAI's read-back had the chat's usage only: the hold (with its image) stays.
    expect(job.maybeCharged).toBe(true)
    expect(job.progress!.image).toBe(true)
    expect(job.hold!).toBeGreaterThanOrEqual(job.holdParts!.image)
    expect(h.spend.today().spent).toBe(0)
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
  })

  it('an image seen starting stays written down when the stop can’t be confirmed', async () => {
    h = await chatHarness('stop-lost-image')
    // Cancelling fails; reading it back later gives the chat's usage only.
    h.key.value = 'sk-fake-slow_lost_image-chattestchat2'
    const { asstId } = await sendAndStop(
      h,
      'Draw a kite over the sea at sunset with gulls',
      (m) => (m.items ?? []).some((i) => i.type === 'image'),
      'image'
    )
    const job = roundOf(h, asstId)!
    expect(job.maybeCharged).toBe(true)
    expect(job.imageStarted).toBe(true)
    expect(job.hold!).toBeCloseTo(fullOf(job), 9)
    await h.restart()
    const work = recoverWork(h.chat)
    await h.chat.recover()
    await until(
      "!h!.fake.calls.some((c) => c.method === 'GET' && /resp_/.test(c.path)) → false",
      () => {
        if (!h!.fake.calls.some((c) => c.method === 'GET' && /resp_/.test(c.path)))
          throw new Error('not asked yet')
      },
      harnessChanged(h!)
    )
    // The read-back has been dealt with (counted, or not).
    await work.ended('every check the restart started')
    // Usage without the image that started isn't the whole cost: the hold stays.
    expect(roundOf(h, asstId)!.maybeCharged).toBe(true)
    expect(h.spend.today().spent).toBe(0)
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
  })

  it('a request without the image tool settles to chat-only usage, even when it doesn’t stream', async () => {
    h = await chatHarness('stop-job-usage', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    // GPT-5.5 Pro doesn't stream: sent in the background and checked until done.
    h.key.value = 'sk-fake-slow_job_usage-chattestchat2'
    const s = h.chat.createSession()
    const user = await h.chat.send(
      s.id,
      h.draft('hello there', { chatModel: { provider: 'openai', model: 'gpt-5.5-pro' } })
    )
    let asstId = ''
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const a = (await h!.messages(s.id)).find((m) => m.replyTo === user.id)
        if (!a || !roundOf(h!, a.id)?.handle) throw new Error('not yet')
        asstId = a.id
      },
      { timeout: 10_000, interval: 10 }
    )
    await h.chat.stop(s.id)
    await h.idle(s.id)
    const job = roundOf(h, asstId)!
    // With the daily cap on the image tool isn't sent: no image could start.
    expect(job.holdParts!.image).toBe(0)
    expect(job.imageStarted).toBeUndefined()
    expect(job.maybeCharged).toBeUndefined()
    expect(h.spend.today().spent).toBeCloseTo(job.settle!.cost.usd, 9)
    expect(h.spend.today().spent).toBeGreaterThan(0)
    expect(h.spend.today().reserved).toBe(0)
  })
})

describe('reading a stopped response back', () => {
  const client = (resp: Record<string, unknown>): OpenAIClient =>
    ({ request: async () => resp }) as unknown as OpenAIClient
  const handle = { provider: 'openai', op: 'chat' as const, id: 'resp_1', data: { stored: true } }
  const chatUsage = { input_tokens: 100, output_tokens: 50 }

  it('an image call cut off before its result makes chat-only usage not the whole cost', async () => {
    const r = await endedChat(
      client({
        status: 'cancelled',
        output: [{ type: 'image_generation_call', id: 'ig_1', status: 'in_progress' }],
        usage: chatUsage
      }),
      handle,
      'gpt-6.2-sol'
    )
    expect(r).toEqual({ running: false, usage: null, image: true })
  })

  it('with no image call, the chat’s usage is the cost', async () => {
    const r = await endedChat(
      client({ status: 'cancelled', output: [], usage: chatUsage }),
      handle,
      'gpt-6.2-sol'
    )
    expect(r).toMatchObject({ running: false, image: false })
    expect(r && !r.running && r.usage?.length).toBeTruthy()
  })
})
