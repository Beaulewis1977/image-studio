// Once quitting has started, the final limits check refuses every paid request
// (round 1 of the 1.9.2 review, P1 8): one that was waiting for its key as you
// quit isn't sent, and isn't charged. Fake servers only: no real API is ever
// called and nothing is charged. Race-free: the request is held at its key read
// (the last await before the final check) until the test releases it.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { chatHarness, GEMINI_IMAGE, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const CAP_OFF = { spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } } }

describe('quitting: a request waiting for its key isn’t sent (1.9.2, round 1 P1 8)', () => {
  it('Direct image: not sent, not charged, nothing held', async () => {
    h = await chatHarness('quit-final-direct', CAP_OFF)
    const s = h.chat.createSession()
    const held = h.holdKey('google')
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: GEMINI_IMAGE }))
    await held.reached
    h.chat.beginClose()
    held.release()
    const a = reply(await h.idle(s.id))
    expect(a.error?.title).toBe('The app is quitting')
    expect(a.charged).toBe('no')
    expect(h.gemini.bodies.filter((b) => b.model === GEMINI_IMAGE.model)).toHaveLength(0)
    const [job] = h.jobs.forMessage(a.id)
    expect(job.maybeCharged).toBeFalsy()
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('a chat step: not sent, not charged', async () => {
    h = await chatHarness('quit-final-chat', CAP_OFF)
    const s = h.chat.createSession()
    const held = h.holdKey('openai')
    await h.chat.send(s.id, h.draft('Say hi', { mode: 'general' }))
    await held.reached
    h.chat.beginClose()
    held.release()
    const a = reply(await h.idle(s.id))
    expect(a.charged).toBe('no')
    expect(
      h.fake.calls.filter((c) => c.method === 'POST' && c.path === '/v1/responses')
    ).toHaveLength(0)
    expect(h.jobs.forMessage(a.id)[0].maybeCharged).toBeFalsy()
  })
})
