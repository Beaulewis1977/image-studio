// An answer too large to keep (1.9.2, item 1, as its agreed fallback after
// round 2 of the review): a reply Google made and sent whole (2xx) but over
// the app's limit for one reply says so ("Too large to keep"), and is held
// for the day it was sent like any other request that may have been charged:
// the hold is set before the jobs journal is written, and it's never counted
// in the spend record (a Known limit). It stays "may have been charged"
// (Retry asks first), and in a chat the reply ends after its step, so it
// isn't asked for again. Fake servers only: no real API is ever called and
// nothing is charged. The harness's answer cap stands in for the app's own
// limit, so no reply that big is ever built.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
import type { JobRecord } from '../src/main/chat/jobs'
import { GeminiClient } from '../src/main/providers/gemini/client'
import { BodyTooLargeError, type Fetcher } from '../src/main/net/http'
import { ProviderError } from '../src/main/providers/types'
import { CHARGED_STOPPED } from '../src/main/chat/service'
import { chatHarness, GEMINI_CHAT, OPENAI_CHAT, type ChatHarness } from './chat-harness'

const NB3 = { provider: 'google', model: 'gemini-nano-banana-3' }
/** Far below any picture's answer (the models list was read before it's set). */
const CAP = 512

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const toolCards = (m: Message): ReplyTool[] =>
  (m.items ?? []).filter((i): i is ReplyTool => i.type === 'tool')
const nb3Posts = () => h!.gemini.bodies.filter((b) => b.model === NB3.model)
const chatRounds = () =>
  h!.fake.calls.filter((c) => c.method === 'POST' && c.path === '/v1/responses').length
const rows = () => h!.spend.rowsIn({ start: 0, end: Number.POSITIVE_INFINITY })
const imageJobs = (messageId: string) =>
  h!.jobs.forMessage(messageId).filter((j) => j.op === 'image')

describe('Direct: an answer too large to keep is held for its day (1.9.2)', () => {
  it('failed, "may have been charged", its hold kept for the day, no spend row; Retry asks first', async () => {
    h = await chatHarness('too-large-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    h.gemini.setScenario('triple')
    h.answerCap.value = CAP
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.error?.title).toBe('Too large to keep')
    expect(a.error?.message).toMatch(/more than the app’s 400 MB limit for one reply/)
    // It says what happens to it, and no longer that it's counted.
    expect(a.error?.message).toMatch(
      /It may have been charged, so what was held for it counts toward today’s daily cap\./
    )
    expect(a.error?.message).not.toMatch(/counted at/)
    expect(a.charged).toBe('maybe')
    expect(nb3Posts()).toHaveLength(1)
    // Nothing in it was kept.
    expect(h.db.assets.list().filter((x) => x.messageId === a.id)).toHaveLength(0)
    // Held for its day at exactly what was held for it (its bound, with the
    // cap on), and never counted: no spend row, nothing on the message.
    const [job] = imageJobs(a.id)
    expect(job.hold).toBeGreaterThan(0.5)
    expect(job.state).toBe('failed')
    expect(job.maybeCharged).toBe(true)
    expect(rows().filter((r) => r.jobId === job.id)).toHaveLength(0)
    expect(a.cost?.usd ?? 0).toBe(0)
    expect(a.costJobs ?? []).toEqual([])
    expect(h.spend.today().spent).toBeCloseTo(0, 9)
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
    // The next start holds it again, once (by its id), and still counts nothing.
    await h.restart()
    await h.chat.recover()
    expect(h.spend.today().spent).toBeCloseTo(0, 9)
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
    expect(rows().filter((r) => r.jobId === job.id)).toHaveLength(0)
    // Retry asks first (it may charge again), and sends nothing until you OK it.
    h.answerCap.value = Number.POSITIVE_INFINITY
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.messages(s.id)).confirm?.reason).toBe('may-charge-again')
    expect(nb3Posts()).toHaveLength(1)
  })

  it('with the daily cap off: held at its estimate (what was held), not counted', async () => {
    h = await chatHarness('too-large-direct-off', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.answerCap.value = CAP
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    expect(a.error?.title).toBe('Too large to keep')
    const [job] = imageJobs(a.id)
    // The estimate (one 1K image), far below the bound.
    expect(job.hold).toBeGreaterThan(0.03)
    expect(job.hold).toBeLessThan(0.1)
    expect(job.maybeCharged).toBe(true)
    expect(rows().filter((r) => r.jobId === job.id)).toHaveLength(0)
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
  })
})

describe('the chat’s create_image: too large to keep ends the reply (1.9.2)', () => {
  it('OpenAI chat: held for its day; the model gets no step to ask again; a new message goes through', async () => {
    h = await chatHarness('too-large-tool', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.gemini.setScenario('triple')
    h.answerCap.value = CAP
    const s = h.chat.createSession()
    // "retry": the fake chat model calls the tool again after a failed result.
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple, retry', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices).toContain(CHARGED_STOPPED)
    const cards = toolCards(a)
    expect(cards).toHaveLength(1)
    expect(cards[0].status).toBe('failed')
    expect(cards[0].error?.title).toBe('Too large to keep')
    expect(cards[0].charged).toBe('maybe')
    // The model never got the step in which it would have asked again.
    expect(chatRounds()).toBe(1)
    expect(nb3Posts()).toHaveLength(1)
    const [job] = imageJobs(a.id)
    expect(job.hold).toBeGreaterThan(0)
    expect(job.maybeCharged).toBe(true)
    expect(rows().filter((r) => r.jobId === job.id)).toHaveLength(0)
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
    // A new message is a new request: it's sent and made.
    h.answerCap.value = Number.POSITIVE_INFINITY
    h.gemini.setScenario('ok')
    await h.chat.send(
      s.id,
      h.draft('Create an image of a green pear', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const b = reply(await h.idle(s.id))
    expect(b.status).toBe('done')
    expect((b.items ?? []).filter((i) => i.type === 'image' && i.status === 'done')).toHaveLength(1)
    expect(nb3Posts()).toHaveLength(2)
  })

  it('Gemini chat: the reply ends, and the next message is accepted (every call goes back with its result)', async () => {
    h = await chatHarness('too-large-tool-gemini', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.answerCap.value = CAP
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: GEMINI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices).toContain(CHARGED_STOPPED)
    expect(toolCards(a)[0].error?.title).toBe('Too large to keep')
    h.answerCap.value = Number.POSITIVE_INFINITY
    await h.chat.send(s.id, h.draft('Thanks!', { chatModel: GEMINI_CHAT, imageModel: NB3 }))
    const b = reply(await h.idle(s.id))
    expect(b.status).toBe('done')
    expect(b.error).toBeUndefined()
  })
})

describe('too large to keep while the jobs journal can’t be written (round 2 of the 1.9.2 review)', () => {
  /**
   * The journal takes an image job as it's sent, then nothing more for it
   * (the file is locked, say): not its end, not a settlement.
   */
  function lockJournalOnceSent(): void {
    const jobs = h!.jobs as unknown as { write(j: JobRecord, sync: boolean): Promise<void> }
    const write = jobs.write.bind(h!.jobs)
    vi.spyOn(jobs, 'write').mockImplementation((j, sync) =>
      j.op === 'image' && (j.settle || (j.state !== 'submitting' && j.state !== 'running'))
        ? Promise.reject(new Error('EBUSY: resource busy or locked'))
        : write(j, sync)
    )
  }
  const rowsOf = (jobId: string) => rows().filter((r) => r.jobId === jobId)

  it('Direct: held for its day all the same, never counted; the next start holds it once', async () => {
    h = await chatHarness('too-large-locked-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
    })
    h.gemini.setScenario('triple')
    h.answerCap.value = CAP
    lockJournalOnceSent()
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('failed')
    expect(a.charged).toBe('maybe')
    expect(nb3Posts()).toHaveLength(1)
    const [job] = imageJobs(a.id)
    const held = job.hold!
    expect(held).toBeGreaterThan(0.5)
    // The hold for the day is set before the journal is written, so it's there
    // even though the write failed; nothing is counted (no spend row).
    expect(h.spend.today().reserved).toBeCloseTo(held, 9)
    expect(h.spend.today().spent).toBeCloseTo(0, 9)
    expect(rowsOf(job.id)).toHaveLength(0)
    expect(a.costJobs ?? []).toEqual([])
    // The next start (the journal has the job as it was sent): held once, by
    // its id, never on top of itself and never counted as well.
    await h.restart()
    await h.chat.recover()
    expect(h.jobs.get(job.id)!.maybeCharged).toBe(true)
    expect(h.spend.today().reserved).toBeCloseTo(held, 9)
    expect(h.spend.today().spent).toBeCloseTo(0, 9)
    expect(rowsOf(job.id)).toHaveLength(0)
    // Retry asks first (it may charge again), and sends nothing until you OK it.
    h.answerCap.value = Number.POSITIVE_INFINITY
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.messages(s.id)).confirm?.reason).toBe('may-charge-again')
    expect(nb3Posts()).toHaveLength(1)
  })

  it('the chat’s create_image: the same, and the model gets no step to ask again', async () => {
    h = await chatHarness('too-large-locked-tool', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.gemini.setScenario('triple')
    h.answerCap.value = CAP
    lockJournalOnceSent()
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple, retry', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    expect(chatRounds()).toBe(1)
    expect(nb3Posts()).toHaveLength(1)
    const [job] = imageJobs(a.id)
    const held = job.hold!
    expect(held).toBeGreaterThan(0)
    expect(h.spend.today().reserved).toBeCloseTo(held, 9)
    expect(rowsOf(job.id)).toHaveLength(0)
    await h.restart()
    await h.chat.recover()
    expect(h.jobs.get(job.id)!.maybeCharged).toBe(true)
    expect(h.spend.today().reserved).toBeCloseTo(held, 9)
    expect(rowsOf(job.id)).toHaveLength(0)
    expect(nb3Posts()).toHaveLength(1)
  })
})

describe('only an answer the provider made counts as too large to keep (1.9.2)', () => {
  /** A Gemini client whose every answer is "too large", with this status. */
  const client = (status: number | undefined) => {
    const fetcher: Fetcher = async () => {
      const err = new BodyTooLargeError()
      err.status = status
      throw err
    }
    return new GeminiClient({
      base: 'https://generativelanguage.googleapis.com/v1beta',
      fetcher,
      getKey: async () => 'test-key'
    })
  }
  const failure = async (
    c: GeminiClient,
    method: 'GET' | 'POST'
  ): Promise<ProviderError | undefined> => {
    try {
      await c.request(method, method === 'GET' ? '/models' : '/interactions', {
        ...(method === 'POST' ? { body: {} } : {}),
        maxBytes: 96 * 1024 * 1024
      })
    } catch (err) {
      return err as ProviderError
    }
    return undefined
  }

  it('a POST answered 200: too large to keep (may have been charged)', async () => {
    const err = await failure(client(200), 'POST')
    expect(err).toBeInstanceOf(ProviderError)
    expect(err?.info.title).toBe('Too large to keep')
    expect(err?.charged).toBe('maybe')
  })

  it('an error answer (500) or a GET is "Answer too large", as before', async () => {
    for (const [status, method] of [
      [500, 'POST'],
      [undefined, 'POST'],
      [200, 'GET']
    ] as const) {
      const err = await failure(client(status), method)
      expect(err?.info.title).toBe('Answer too large')
    }
  })
})

describe('an image answer read as it arrives (1.10.0)', () => {
  /** A Gemini client whose image answers come with this status and body. */
  const client = (status: number, text: string) =>
    new GeminiClient({
      base: 'https://generativelanguage.googleapis.com/v1beta',
      fetcher: async () => {
        throw new Error('not used for image answers')
      },
      streamFetcher: async () => ({
        ok: status >= 200 && status < 300,
        status,
        header: () => null,
        body: new Response(text).body
      }),
      getKey: async () => 'test-key'
    })
  const failure = async (c: GeminiClient, maxBytes: number): Promise<ProviderError | undefined> => {
    try {
      await c.requestDecoding('/interactions', { body: {}, maxBytes })
    } catch (err) {
      return err as ProviderError
    }
    return undefined
  }
  const answer = JSON.stringify({
    status: 'completed',
    steps: [{ type: 'model_output', content: [{ type: 'image', data: 'QUJD'.repeat(400) }] }]
  })

  it('over its limit, answered 200: too large to keep (may have been charged)', async () => {
    const err = await failure(client(200, answer), 1024)
    expect(err).toBeInstanceOf(ProviderError)
    expect(err?.info.title).toBe('Too large to keep')
    expect(err?.charged).toBe('maybe')
  })

  it('an error answer is classified and not charged; one under its limit is read', async () => {
    const err = await failure(client(500, '{"error":{"code":500,"message":"x"}}'), 1024)
    expect(err?.info.title).not.toBe('Too large to keep')
    expect(err?.charged).toBe('no')
    const ok = await client(200, answer).requestDecoding('/interactions', {
      body: {},
      maxBytes: answer.length
    })
    expect(ok.parts).toHaveLength(1)
    expect(Buffer.from(ok.parts[0]).toString()).toBe('ABC'.repeat(400))
  })

  it('what came back that isn’t an answer: may have been charged, nothing saved', async () => {
    const err = await failure(client(200, '{"steps":[{"data":"QUJ'), 1 << 20)
    expect(err?.info.title).toBe('Unexpected answer')
    expect(err?.charged).toBe('maybe')
  })
})
