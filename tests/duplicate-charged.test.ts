// Duplicating a chat while its reply is being made (1.9.2, item 6): the copy
// is left as a restart would leave it ("may have been charged", so its Retry
// asks first; nothing left spinning or waiting). Before, the copy's reply was
// only renamed "interrupted": no "may have been charged", a Retry that didn't
// ask, and its images still "pending". Fake servers only: no real API is ever
// called and nothing is charged. Race-free: the request is held at its key
// read until the test releases it.

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage } from '../src/shared/chat'
import { chatHarness, GEMINI_IMAGE, type ChatHarness } from './chat-harness'
import { harnessChanged, until } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const images = (m: Message): ReplyImage[] =>
  (m.items ?? []).filter((i): i is ReplyImage => i.type === 'image')

describe('Duplicate while a reply is being made (1.9.2)', () => {
  it('the copy’s reply is interrupted, “may have been charged”, nothing pending; its Retry asks first', async () => {
    h = await chatHarness('duplicate-charged', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    const s = h.chat.createSession()
    const held = h.holdKey('google')
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: GEMINI_IMAGE }))
    await held.reached
    // Its image placeholder is there, still pending.
    await until(
      'the reply shows its pending image',
      async () => images(reply(await h!.messages(s.id)))[0]?.status === 'pending',
      harnessChanged(h)
    )
    const copy = await h.chat.branchSession(s.id, null)
    held.release()
    await h.idle(s.id)
    const a = reply(await h.messages(copy.id))
    expect(a.status).toBe('interrupted')
    expect(a.charged).toBe('maybe')
    expect(images(a).map((i) => i.status)).toEqual(['failed'])
    // Its Retry asks first (it may charge again), and nothing is sent.
    const posts = h.gemini.bodies.length
    await h.chat.retry(copy.id, a.id)
    expect(reply(await h.messages(copy.id)).confirm?.reason).toBe('may-charge-again')
    expect(h.gemini.bodies.length).toBe(posts)
  })
})
