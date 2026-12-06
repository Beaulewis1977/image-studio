// 1.8.1: a spending record (db\spend.ndjson) that's there but can't be read
// blocks every paid send, whatever the daily cap: no spend is known, so no
// budget can be checked. A hard stop with no override, on the PC and the
// phone. Fake servers and temp folders only.

import { mkdir } from 'node:fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { SPEND_UNREADABLE } from '../src/main/chat/paid-work'
import { SpendLedger } from '../src/main/chat/spend'
import type { Message } from '../src/shared/chat'
import { chatHarness, OPENAI_IMAGE, type ChatHarness } from './chat-harness'
import { untilChat } from './until'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

/** Every request the fake OpenAI server got (chat replies and images). */
const posts = (x: ChatHarness): number =>
  x.fake.responses.bodies.filter(
    (b) => b.path === '/v1/responses' || b.path.startsWith('/v1/images/')
  ).length

/** A harness whose spending record is there but can't be read (a folder at its path), daily cap off. */
async function unreadable(name: string): Promise<ChatHarness> {
  const x = await chatHarness(name, {
    spending: {
      askAboveUsd: 100,
      dailyCap: { enabled: false, usd: 5 },
      overall: { enabled: true, usd: 1000, hardStop: true }
    }
  })
  await mkdir(SpendLedger.pathIn(x.dataDir), { recursive: true })
  await x.restart()
  expect(x.spend.unreadable).toBe(true)
  return x
}

/** Send, and wait for the message to stop and wait (the chat's own change, never a time slot). */
async function sendBlocked(
  x: ChatHarness,
  sid: string,
  draft: Parameters<ChatHarness['chat']['send']>[1],
  origin?: 'phone'
): Promise<Message> {
  const m = await x.chat.send(sid, draft, origin)
  const mine = async (): Promise<Message | undefined> =>
    (await x.messages(sid)).find((y) => y.id === m.id)
  await untilChat(x.chat, sid, async () => (await mine())?.status === 'waiting')
  return (await mine())!
}

describe('an unreadable spending record (1.8.1)', () => {
  it('blocks a chat message with the daily cap off; Send anyway is refused, on the PC and the phone', async () => {
    h = await unreadable('unreadable-chat')
    const s = h.chat.createSession()
    const m = await sendBlocked(h, s.id, h.draft('Hello'))
    expect(m.confirm).toMatchObject({
      reason: 'spend-unreadable',
      blocked: true,
      message: SPEND_UNREADABLE
    })
    await expect(h.chat.confirm(s.id, m.id, null, true)).rejects.toThrow(SPEND_UNREADABLE)
    await expect(h.chat.confirm(s.id, m.id, null, true, 'phone')).rejects.toThrow(SPEND_UNREADABLE)
    expect((await h.messages(s.id)).find((y) => y.id === m.id)?.status).toBe('waiting')
    expect(posts(h)).toBe(0)
  })

  it('blocks a message the phone sends, the same way', async () => {
    h = await unreadable('unreadable-phone')
    const s = h.chat.createSession()
    const m = await sendBlocked(h, s.id, h.draft('Hello from the phone'), 'phone')
    expect(m.confirm).toMatchObject({ reason: 'spend-unreadable', blocked: true })
    expect(posts(h)).toBe(0)
  })

  it('blocks a Direct image', async () => {
    h = await unreadable('unreadable-direct')
    const s = h.chat.createSession()
    const m = await sendBlocked(
      h,
      s.id,
      h.draft('A red kite', { mode: 'direct', imageModel: OPENAI_IMAGE })
    )
    expect(m.confirm).toMatchObject({ reason: 'spend-unreadable', blocked: true })
    expect(posts(h)).toBe(0)
  })

  it('Retry shows the block, never an OK to ask for (even for a reply that may have been charged)', async () => {
    h = await chatHarness('unreadable-retry', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.key.value = 'sk-fake-servererror-unreadretry01'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red fox', { mode: 'direct', imageModel: OPENAI_IMAGE }))
    const a = (await h.idle(s.id)).filter((m) => m.role === 'assistant').at(-1)!
    expect(a.status).toBe('failed')
    // The record can't be read now (as after a start with it locked).
    h.spend.unreadable = true
    h.key.value = 'sk-fake-ok-unreadretryretry02'
    const before = posts(h)
    await h.chat.retry(s.id, a.id)
    const after = (await h.messages(s.id)).find((m) => m.id === a.id)!
    expect(after.confirm).toMatchObject({
      reason: 'spend-unreadable',
      blocked: true,
      message: SPEND_UNREADABLE
    })
    await expect(h.chat.confirmRetry(s.id, a.id, true)).rejects.toThrow(SPEND_UNREADABLE)
    expect(posts(h)).toBe(before)
  })

  it('a readable record changes nothing (the same message goes)', async () => {
    h = await chatHarness('readable-chat', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    expect(h.spend.unreadable).toBe(false)
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hello'))
    const ms = await h.idle(s.id)
    expect(ms.find((y) => y.role === 'assistant')?.status).toBe('done')
    expect(posts(h)).toBeGreaterThan(0)
  })
})
