// 1.7.1 B3 (tests only; nothing changed): a step you stop stays "may have
// been charged", with its hold, unless OpenAI's read-back reports its usage.
// In the 14a and 14c checks every stopped step's read-back said "usage": null
// (as OpenAI's cancel example does), so nothing proved $0 and the hold stayed.
// When usage is reported, even $0, it's counted exactly and the hold goes,
// and (follow-up 5, after the 1.7.1 real-data check) the reply's "may have
// been charged" follows it once every request of it is settled.
// Fake OpenAI server only: no real API, $0.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JobRecord } from '../src/main/chat/jobs'
import { chatHarness, type ChatHarness, type HarnessSettings } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
})

const CAP: HarnessSettings = { spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } } }
const FAST = { stopIdWaitMs: 2_000, closeWaitMs: 2_000, cancelRetryMs: [0, 10, 10] }
const POSTS = /^\/v1\/responses$/

/** Send a slow reply, wait for its text to start, and press Stop. */
async function stopped(x: ChatHarness): Promise<{ sid: string; job: JobRecord }> {
  const s = x.chat.createSession()
  const user = await x.chat.send(s.id, x.draft('hello there, tell me about kites please'))
  await vi.waitFor(
    async () => {
      const a = (await x.messages(s.id)).find((m) => m.replyTo === user.id)
      const posted = x.fake.calls.some((c) => c.method === 'POST' && POSTS.test(c.path))
      if (!a?.text || !posted) throw new Error('not yet')
    },
    { timeout: 10_000, interval: 5 }
  )
  await x.chat.stop(s.id)
  const a = (await x.idle(s.id)).find((m) => m.replyTo === user.id)!
  expect(a.status).toBe('stopped')
  return { sid: s.id, job: x.jobs.forMessage(a.id).find((j) => j.op === 'chat')! }
}

describe('a stopped step and its read-back', () => {
  it('"usage": null (what OpenAI returned in the checks): still "may have been charged", its hold kept', async () => {
    h = await chatHarness('fix171-stop-null', CAP, { timing: FAST })
    h.key.value = 'sk-fake-slow_stream-chattestchat2'
    const { sid, job } = await stopped(h)
    const j = h.jobs.get(job.id)!
    expect(j.maybeCharged).toBe(true)
    expect(j.settle).toBeUndefined()
    expect(h.spend.today().reserved).toBeGreaterThan(0)
    expect(h.spend.today().spent).toBe(0)
    const a = (await h.messages(sid)).find((m) => m.id === job.messageId)!
    expect(a.charged).toBe('maybe')
  })

  it('usage reported at $0: counted as exactly $0 and its hold goes (nothing else changes)', async () => {
    h = await chatHarness('fix171-stop-zero', CAP, { timing: FAST })
    h.key.value = 'sk-fake-slow_stream-chattestchat2'
    const model = { provider: 'openai', model: 'gpt-6.2-sol' }
    vi.spyOn(h.openai.chat, 'ended').mockResolvedValue({
      running: false,
      image: false,
      usage: [
        { category: 'chat', model, unit: 'input_token', quantity: 0 },
        { category: 'chat', model, unit: 'output_token', quantity: 0 }
      ]
    })
    const { job } = await stopped(h)
    await vi.waitFor(() => {
      const j = h!.jobs.get(job.id)!
      expect(j.maybeCharged).toBeUndefined()
      expect(j.settle?.cost.usd).toBe(0)
      expect(h!.spend.today().reserved).toBe(0)
    })
    expect(h.spend.today().spent).toBe(0)
    // The reply follows its settled usage (follow-up 5): "Not charged", and
    // Retry doesn't ask "may charge again" (it isn't asked to OK anything).
    await vi.waitFor(async () => {
      const a = (await h!.messages(job.sessionId)).find((m) => m.id === job.messageId)!
      expect(a.status).toBe('stopped')
      expect(a.charged).toBe('no')
    })
    await h.chat.retry(job.sessionId, job.messageId)
    const after = (await h.messages(job.sessionId)).find((m) => m.id === job.messageId)!
    expect(after.confirm?.items ?? []).not.toContain('may-charge-again')
  })

  it('usage reported above $0: the flag goes (the cost shows), the hold goes, counted once', async () => {
    h = await chatHarness('fix171-stop-paid', CAP, { timing: FAST })
    h.key.value = 'sk-fake-slow_stream-chattestchat2'
    const model = { provider: 'openai', model: 'gpt-6.2-sol' }
    vi.spyOn(h.openai.chat, 'ended').mockResolvedValue({
      running: false,
      image: false,
      usage: [
        { category: 'chat', model, unit: 'input_token', quantity: 1_000 },
        { category: 'chat', model, unit: 'output_token', quantity: 100 }
      ]
    })
    const { sid, job } = await stopped(h)
    await vi.waitFor(async () => {
      const j = h!.jobs.get(job.id)!
      expect(j.maybeCharged).toBeUndefined()
      expect(j.settle?.cost.usd).toBeGreaterThan(0)
      const a = (await h!.messages(sid)).find((m) => m.id === job.messageId)!
      expect(a.charged).toBeUndefined()
      expect(a.cost?.usd).toBeCloseTo(j.settle!.cost.usd, 10)
    })
    expect(h.spend.today().reserved).toBe(0)
    expect(h.spend.today().spent).toBeCloseTo(h.jobs.get(job.id)!.settle!.cost.usd, 10)
  })
})
