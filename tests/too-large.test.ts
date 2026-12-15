// An answer too large to keep (1.9.2, item 1): a reply the provider made and
// sent whole (2xx) but over the app's limit for one reply is counted at
// exactly what was held for it (as a reply with no usage reported, 1.8.3),
// once, on its message and in the month's totals; it stays "may have been
// charged" (Retry asks first), and in a chat the reply ends after its step,
// so it isn't asked for again. Fake servers only: no real API is ever called
// and nothing is charged. The harness's answer cap stands in for the app's
// own limit, so no reply that big is ever built.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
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

describe('Direct: an answer too large to keep is counted at what was held for it (1.9.2)', () => {
  it('failed, "may have been charged", one spend row at the hold, nothing held for the day; Retry asks first', async () => {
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
    expect(a.error?.tooLarge).toBe(true)
    expect(a.error?.message).toMatch(/more than the app’s 96 MB limit for one reply/)
    expect(a.charged).toBe('maybe')
    expect(nb3Posts()).toHaveLength(1)
    // Nothing in it was kept.
    expect(h.db.assets.list().filter((x) => x.messageId === a.id)).toHaveLength(0)
    // Counted once, at exactly what was held for it (its bound, with the cap on).
    const [job] = imageJobs(a.id)
    expect(job.hold).toBeGreaterThan(0.5)
    expect(job.state).toBe('done')
    expect(job.maybeCharged).toBeFalsy()
    const mine = rows().filter((r) => r.jobId === job.id)
    expect(mine).toHaveLength(1)
    expect(mine[0].usd).toBeCloseTo(job.hold!, 9)
    expect(a.cost?.usd).toBeCloseTo(job.hold!, 9)
    expect(a.costJobs).toEqual([job.id])
    expect(h.spend.today().spent).toBeCloseTo(job.hold!, 9)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
    // The next start adds nothing for it (no hold for the day on top of the row).
    await h.restart()
    await h.chat.recover()
    expect(h.spend.today().spent).toBeCloseTo(job.hold!, 9)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
    // Retry asks first (it may charge again), and sends nothing until you OK it.
    h.answerCap.value = Number.POSITIVE_INFINITY
    await h.chat.retry(s.id, a.id)
    expect(reply(await h.messages(s.id)).confirm?.reason).toBe('may-charge-again')
    expect(nb3Posts()).toHaveLength(1)
  })

  it('with the daily cap off: counted at its estimate (what was held)', async () => {
    h = await chatHarness('too-large-direct-off', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.answerCap.value = CAP
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    const a = reply(await h.idle(s.id))
    expect(a.error?.tooLarge).toBe(true)
    const [job] = imageJobs(a.id)
    // The estimate (one 1K image), far below the bound.
    expect(job.hold).toBeGreaterThan(0.03)
    expect(job.hold).toBeLessThan(0.1)
    expect(
      rows()
        .filter((r) => r.jobId === job.id)
        .map((r) => r.usd)
    ).toEqual([job.hold])
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })
})

describe('the chat’s create_image: too large to keep ends the reply (1.9.2)', () => {
  it('OpenAI chat: counted at the hold; the model gets no step to ask again; a new message goes through', async () => {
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
    expect(cards[0].error?.tooLarge).toBe(true)
    // The model never got the step in which it would have asked again.
    expect(chatRounds()).toBe(1)
    expect(nb3Posts()).toHaveLength(1)
    const [job] = imageJobs(a.id)
    expect(job.maybeCharged).toBeFalsy()
    expect(
      rows()
        .filter((r) => r.jobId === job.id)
        .map((r) => r.usd)
    ).toEqual([job.hold])
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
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
    expect(toolCards(a)[0].error?.tooLarge).toBe(true)
    h.answerCap.value = Number.POSITIVE_INFINITY
    await h.chat.send(s.id, h.draft('Thanks!', { chatModel: GEMINI_CHAT, imageModel: NB3 }))
    const b = reply(await h.idle(s.id))
    expect(b.status).toBe('done')
    expect(b.error).toBeUndefined()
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
    expect(err?.info.tooLarge).toBe(true)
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
      expect(err?.info.tooLarge).toBeUndefined()
    }
  })
})
