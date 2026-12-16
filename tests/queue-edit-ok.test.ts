// Codex round 1 of PR #49 (at b0fe56c), finding 1 (also on main): editing a
// message while it waits for your OK. Its card is for the old text, so an OK
// given after the edit isn't counted: the queue runs the gate again and asks
// with the new amount (a clip's length and resolution too) before anything
// is sent. Fake servers and temp folders only: no real API is called,
// nothing is charged.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message } from '../src/shared/chat'
import {
  chatHarness,
  GEMINI_CHAT,
  GEMINI_IMAGE,
  GEMINI_VIDEO,
  type ChatHarness
} from './chat-harness'
import { harnessChanged, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const videoPosts = () =>
  h!.gemini.bodies.filter(
    (b) => (b.response_format as { type?: string } | undefined)?.type === 'video'
  )

async function user(sid: string, id: string): Promise<Message> {
  return (await h!.messages(sid)).find((m) => m.id === id)!
}

describe('editing a message while it waits for your OK', () => {
  it('a clip: the OK on the old card isn’t counted; it asks again with the new amount, then sends the new text', async () => {
    h = await chatHarness('queue-edit-ok')
    const s = h.chat.createSession()
    const draft = {
      ...h.draft('A paper boat', {
        chatModel: GEMINI_CHAT,
        imageModel: GEMINI_IMAGE,
        videoModel: GEMINI_VIDEO,
        video: { duration: 4, resolution: '360p', aspectRatio: '16:9' }
      }),
      mode: 'direct' as const,
      directVideo: true
    }
    const sent = await h.chat.send(s.id, draft)
    await until(
      'the clip to wait for its OK',
      async () => (await user(s.id, sent.id)).status === 'waiting',
      harnessChanged(h)
    )
    const before = (await user(s.id, sent.id)).confirm!
    expect(before.reason).toBe('video')

    // A much longer prompt: its bound (the most it can cost) is higher.
    const longer = `A paper boat ${'drifting slowly across a calm, misty pond at dawn, '.repeat(2000)}`
    await h.chat.editQueued(s.id, sent.id, longer)
    expect((await user(s.id, sent.id)).askAgain).toBe(true)

    // Your OK on the card as it was shown: nothing is sent; it asks again.
    await h.chat.confirm(s.id, sent.id, null, true)
    await until(
      'the clip to ask again',
      async () => {
        const m = await user(s.id, sent.id)
        return m.status === 'waiting' && !m.askAgain
      },
      harnessChanged(h)
    )
    expect(videoPosts()).toHaveLength(0)
    const again = (await user(s.id, sent.id)).confirm!
    expect(again.reason).toBe('video')
    expect(again.estimateUsd).toBeGreaterThan(before.estimateUsd + 0.05)
    expect(again.message).toMatch(/^Video is expensive: 4 s, 360p, about /)

    // Your OK on the new card: the new text goes, once.
    await h.chat.confirm(s.id, sent.id, null, true)
    await until('the clip to be sent', () => videoPosts().length === 1, harnessChanged(h))
    const input = videoPosts()[0].input as { content: { type: string; text?: string }[] }[]
    expect(input[0].content[0].text).toBe(longer.trim())
  })
})
