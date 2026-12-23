// 1.12.1, Codex round 1, item 2: an OpenAI reply without its whole usage
// (input and output tokens) counts exactly what was held for it, never $0,
// says so, and is never continued from. What its image tool reported still
// gives its images their own cost, never counted twice. Fake OpenAI server only ($0).

import { afterEach, describe, expect, it } from 'vitest'
import type { Message, ReplyImage } from '../src/shared/chat'
import { chatHarness, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!

describe('an OpenAI reply without its whole usage', () => {
  for (const scenario of ['no_usage', 'part_usage'])
    for (const cap of [true, false])
      for (const [what, options] of [
        ['with the app’s image tool', { appImageTools: true }],
        ['with OpenAI’s built-in image tool', {}]
      ] as const)
        it(`${scenario}, ${what}, the daily cap ${cap ? 'on' : 'off'}: what was held is counted`, async () => {
          h = await chatHarness(`fix1121-${scenario}`, {
            spending: { dailyCap: { enabled: cap, usd: 50 } }
          } as never)
          h.key.value = `sk-fake-${scenario}-fix1121fix1121`
          const s = h.chat.createSession()
          await h.chat.send(s.id, h.draft('Make a picture of a cat', options as never))
          const a = reply(await h.idle(s.id))
          expect(a.status).toBe('done')
          const jobs = h.jobs.forMessage(a.id).filter((j) => j.op === 'chat')
          expect(jobs.length).toBeGreaterThan(0)
          for (const j of jobs) {
            expect(j.hold).toBeGreaterThan(0)
            expect(j.settle?.cost.usd).toBeCloseTo(j.hold!, 10)
            expect(j.settle?.cost.estimated).toBe(true)
          }
          const chat = jobs.reduce((n, j) => n + j.hold!, 0)
          expect(a.cost!.usd).toBeGreaterThanOrEqual(chat - 1e-9)
          expect(h.spend.today().spent).toBeCloseTo(a.cost!.usd, 8)
          expect(h.spend.today().reserved).toBe(0)
          expect((a.notices ?? []).join(' ')).toMatch(/didn’t report what this reply used/)
          // A later step isn't continued from it.
          for (const b of h.fake.responses.bodies.filter((x) => x.path === '/v1/responses'))
            expect(b.body.previous_response_id).toBeUndefined()
        })
})

describe('its image tool’s own usage, with the chat’s missing', () => {
  it('the image has its cost (gallery, exports), the message only what was held', async () => {
    h = await chatHarness('fix1121-image-cost')
    h.key.value = 'sk-fake-part_usage-fix1121fix1121'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a cat'))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const image = (a.items ?? []).find(
      (i): i is ReplyImage => i.type === 'image' && i.status === 'done'
    )!
    const asset = h.db.assets.get(image.assetId!)!
    expect(asset.costUsd).toBeGreaterThan(0)
    expect(asset.cost!.lines.every((l) => l.category === 'image')).toBe(true)
    expect(asset.cost!.lines.some((l) => l.unit === 'image_output_token')).toBe(true)
    // Counted once: what was held, with nothing added for the image.
    const jobs = h.jobs.forMessage(a.id)
    expect(jobs).toHaveLength(1)
    expect(a.cost!.usd).toBeCloseTo(jobs[0]!.hold!, 9)
    expect(h.spend.today().spent).toBeCloseTo(jobs[0]!.hold!, 9)
    expect(h.spend.today().reserved).toBe(0)
  })
})
