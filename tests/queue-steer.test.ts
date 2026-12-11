// Sending while a reply is under way never stops it: a queued message is sent
// when the reply finishes, with the whole chat; "Send now" (steer) goes in at
// the reply's next step (after a tool call, before the model is asked again),
// or when it finishes; only "Stop and send now" stops it. A stopped reply's
// text stays in what the model reads (marked as stopped). Fake servers only.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import { chatHarness, FAKECO_IMAGE, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await h?.close()
  h = undefined
})

const assistants = (ms: Message[]): Message[] => ms.filter((m) => m.role === 'assistant')
const bodies = (x: ChatHarness) =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').map((b) => b.body)
const inputText = (b: Record<string, unknown>): string => JSON.stringify(b.input)

async function streaming(x: ChatHarness, sid: string, withText = false): Promise<Message> {
  let a: Message | undefined
  // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
  await vi.waitFor(
    async () => {
      a = assistants(await x.messages(sid)).at(-1)
      if (!a || a.status !== 'streaming' || (withText && !a.text)) throw new Error('not yet')
    },
    { timeout: 10_000, interval: 10 }
  )
  return a!
}

describe('sending while a reply works', () => {
  it('a plain Send never stops the reply: it’s sent when the reply finishes, with the whole chat', async () => {
    h = await chatHarness('steer-plain')
    h.key.value = 'sk-fake-slow_stream-steersteer0001'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Tell me about kites'))
    await streaming(h, s.id, true)
    await h.chat.send(s.id, h.draft('And now about boats'))
    const ms = await h.idle(s.id, 30_000)
    const [first, second] = assistants(ms)
    expect(first.status).toBe('done')
    expect(second.status).toBe('done')
    expect(bodies(h)).toHaveLength(2)
    // The second request carries the whole chat: OpenAI's own copy of it (the
    // chain to the first reply), or the app's copy in full.
    const b = bodies(h)[1]
    expect(!!b.previous_response_id || inputText(b).includes(first.text.slice(0, 20))).toBe(true)
  })

  it('“Send now” in the middle of streaming text waits until the reply ends (never stops it)', async () => {
    h = await chatHarness('steer-midstream')
    h.key.value = 'sk-fake-slow_stream-steersteer0002'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Tell me about kites'))
    await streaming(h, s.id, true)
    const m = await h.chat.send(s.id, { ...h.draft('Shorter please'), steer: true })
    expect(m.steer).toBe(true)
    const ms = await h.idle(s.id, 30_000)
    expect(assistants(ms).map((a) => a.status)).toEqual(['done', 'done'])
  })

  it('“Send now” between tool steps: the reply ends there (its image kept) and the message goes next', async () => {
    h = await chatHarness('steer-tools')
    const ops = h.registry.get('fakeco')!.image!
    const run = ops.run.bind(ops)
    let release!: () => void
    let started!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const begun = new Promise<void>((r) => (started = r))
    vi.spyOn(ops, 'run').mockImplementation(async (req, ctx) => {
      started()
      await gate
      return run(req, ctx)
    })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Make a picture of a robot', { imageModel: FAKECO_IMAGE }))
    await begun
    await h.chat.send(s.id, {
      ...h.draft('make it blue', { imageModel: FAKECO_IMAGE }),
      steer: true
    })
    release()
    const ms = await h.idle(s.id, 30_000)
    const [first, second] = assistants(ms)
    // The first reply kept its image and stopped between steps (not stopped, not failed).
    expect(first.status).toBe('done')
    expect(first.items?.some((i) => i.type === 'image' && i.status === 'done')).toBe(true)
    expect(first.notices?.join(' ')).toMatch(/between steps, to read your new message/)
    expect(second.status).toBe('done')
    // The first turn asked the model once: no follow-up after its tool call.
    expect(h.jobs.forMessage(first.id).filter((j) => j.op === 'chat')).toHaveLength(1)
    const next = inputText(bodies(h)[1])
    expect(next).toContain('make it blue')
    expect(next).toContain('Make a picture of a robot')
    // The user's message comes after the first reply in the chat.
    const order = ms.map((m) => (m.role === 'user' ? m.text : m.role))
    expect(order).toEqual(['Make a picture of a robot', 'assistant', 'make it blue', 'assistant'])
  })

  it('a stopped reply keeps its text in what the model reads next, marked as stopped', async () => {
    h = await chatHarness('steer-stopped')
    h.key.value = 'sk-fake-slow_stream-steersteer0003'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Tell me about kites'))
    await streaming(h, s.id, true)
    await h.chat.stop(s.id)
    const [stopped] = assistants(await h.idle(s.id))
    expect(stopped.status).toBe('stopped')
    expect(stopped.text.length).toBeGreaterThan(0)
    h.key.value = 'sk-fake-ok-steersteersteer04'
    await h.chat.send(s.id, h.draft('Go on'))
    await h.idle(s.id)
    const next = inputText(bodies(h).at(-1)!)
    expect(next).toContain(stopped.text.slice(0, 15))
    expect(next).toContain('[This reply was stopped before it finished.]')
  })
})
