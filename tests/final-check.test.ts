// The final limits check (1.9.1): the last step before every paid request,
// with nothing awaited between it and the POST. Each test holds the request at
// its key read (the last await before the check), changes a limit there, and
// lets it go: nothing may reach the fake server. Fake servers only.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import { chatHarness, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const posts = (path: string): number =>
  h!.fake.calls.filter((c) => c.method === 'POST' && c.path === path).length

describe('the held key read (test hook)', () => {
  it('a request waits at its key read until it is released, then goes', async () => {
    h = await chatHarness('final-check-hook')
    const s = h.chat.createSession()
    const held = h.holdKey('openai')
    await h.chat.send(s.id, h.draft('Say hello', { mode: 'general' }))
    await held.reached
    expect(posts('/v1/responses')).toBe(0)
    held.release()
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect(posts('/v1/responses')).toBe(1)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })
})
