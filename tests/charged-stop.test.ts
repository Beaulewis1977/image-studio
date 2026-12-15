// A paid tool call that fails and may have been charged ends the reply after
// its step (1.9.2, item 3): the chat model can't ask for the same image again
// in that reply (a new call, with a new id, would be a second paid request).
// Fake servers only: no real API is ever called and nothing is charged.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyTool } from '../src/shared/chat'
import { CHARGED_STOPPED } from '../src/main/chat/service'
import { chatHarness, GEMINI_CHAT, OPENAI_CHAT, type ChatHarness } from './chat-harness'

const NB3 = { provider: 'google', model: 'gemini-nano-banana-3' }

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
const CAP_OFF = { spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } } }

describe('a tool call that may have been charged ends the reply (1.9.2)', () => {
  it('OpenAI chat, Google answered with no image: no step to ask again; held for the day; a new message goes through', async () => {
    h = await chatHarness('charged-stop-openai', CAP_OFF)
    h.gemini.setScenario('noimage')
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
    expect(cards[0].charged).toBe('maybe')
    // The model never got the step in which it would have asked again.
    expect(chatRounds()).toBe(1)
    expect(nb3Posts()).toHaveLength(1)
    // What was held for it counts for the day it was sent ("may have been charged").
    const [job] = h.jobs.forMessage(a.id).filter((j) => j.op === 'image')
    expect(job.maybeCharged).toBe(true)
    expect(h.spend.today().reserved).toBeCloseTo(job.hold!, 9)
    // A new message is a new request: it's sent and made.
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
    h = await chatHarness('charged-stop-gemini', CAP_OFF)
    h.gemini.setScenario('noimage')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: GEMINI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices).toContain(CHARGED_STOPPED)
    expect(toolCards(a)[0].charged).toBe('maybe')
    h.gemini.setScenario('ok')
    await h.chat.send(s.id, h.draft('Thanks!', { chatModel: GEMINI_CHAT, imageModel: NB3 }))
    const b = reply(await h.idle(s.id))
    expect(b.status).toBe('done')
    expect(b.error).toBeUndefined()
  })

  it('a failure that wasn’t charged (refused before it ran) doesn’t end the reply', async () => {
    h = await chatHarness('charged-stop-not', CAP_OFF)
    // 402 from Google: refused, not charged.
    h.gemini.setScenario('payment')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(a.notices ?? []).not.toContain(CHARGED_STOPPED)
    expect(toolCards(a)[0].charged).toBe('no')
    // The chat model got its closing step.
    expect(chatRounds()).toBe(2)
  })
})
