// A Gemini reply that only called a tool (no text, nothing made) keeps its
// call and its result in the next request (round 1 of the 1.9.2 review, P2
// 10). Before, a reply with no text, image or note was left out of the
// context, so its saved steps were dropped with it: the call and its result
// both disappeared (Google's "every call needs its result" check can't see
// that). Fake Gemini server only: no real API is ever called and nothing is
// charged.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { CHARGED_STOPPED } from '../src/main/chat/service'
import { chatHarness, GEMINI_CHAT, type ChatHarness } from './chat-harness'

const NB3 = { provider: 'google', model: 'gemini-nano-banana-3' }

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
type Step = { type?: string; id?: string; call_id?: string }

describe('a Gemini reply that only called a tool (1.9.2, round 1 P2 10)', () => {
  it('its call and its result both go in the next request', async () => {
    h = await chatHarness('gemini-tool-only', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    // The chat model calls create_image with no text first; Google sends no image.
    h.gemini.setScenario('quietnoimage')
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: GEMINI_CHAT, imageModel: NB3 })
    )
    const a = reply(await h.idle(s.id))
    expect(a.text.trim()).toBe('')
    expect(a.notices).toContain(CHARGED_STOPPED)
    h.gemini.setScenario('ok')
    await h.chat.send(s.id, h.draft('Thanks!', { chatModel: GEMINI_CHAT, imageModel: NB3 }))
    expect(reply(await h.idle(s.id)).status).toBe('done')
    const chats = h.gemini.bodies.filter((b) => b.model === GEMINI_CHAT.model)
    const input = (chats.at(-1)!.input ?? []) as Step[]
    const calls = input.filter((x) => x.type === 'function_call').map((x) => x.id)
    const results = input.filter((x) => x.type === 'function_result').map((x) => x.call_id)
    expect(calls).toHaveLength(1)
    expect(results).toEqual(calls)
  })
})
