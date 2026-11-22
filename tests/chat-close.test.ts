// Closing the chat service (the app quitting, or a test's harness) waits for
// replies being stopped to finish writing down how far they got, within a time
// limit, and never sends or retries anything. Before, close() returned while a
// stopped reply was still writing, which recreated a test's removed temp folder
// (CI run 45061006140, and a local `npm run check` before the 0.7.0 release).

import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import { chatHarness, type ChatHarness } from './chat-harness'
import { FAKE_TOOL, fakeTool } from './fake-tool'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message | undefined =>
  ms.filter((m) => m.role === 'assistant').at(-1)
const chatRequests = (x: ChatHarness): number =>
  x.fake.responses.bodies.filter((b) => b.path === '/v1/responses').length

/** The session's messages as they are on disk now (the last record of each). */
async function onDisk(x: ChatHarness, sid: string): Promise<Map<string, Message>> {
  const text = await readFile(join(x.dataDir, 'db', 'messages', `${sid}.ndjson`), 'utf8')
  const byId = new Map<string, Message>()
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    // Each line is a change: {"t":"put","m":<the message>} (or a removal).
    const rec = JSON.parse(line) as { t?: string; m?: Message }
    if (rec.t === 'put' && rec.m && typeof rec.m.id === 'string') byId.set(rec.m.id, rec.m)
  }
  return byId
}

const size = async (p: string): Promise<number> => (await stat(p)).size
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function streaming(x: ChatHarness, sid: string): Promise<void> {
  await vi.waitFor(
    async () => {
      if (reply(await x.messages(sid))?.status !== 'streaming') throw new Error('not yet')
    },
    { timeout: 10_000 }
  )
}

describe('closing waits for replies being stopped', () => {
  it('a reply you stopped is written down as stopped before close() returns; nothing after', async () => {
    h = await chatHarness('close-stopped')
    h.key.value = 'sk-fake-slow_stream-closeclose0001'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Tell me about kites'))
    await streaming(h, s.id)
    const asstId = reply(await h.messages(s.id))!.id
    // A queued message: a Stop keeps the queue still, and closing sends nothing.
    await h.chat.send(s.id, h.draft('and then?'))
    const requests = chatRequests(h)
    await h.chat.stop(s.id)
    await h.chat.close()
    const disk = await onDisk(h, s.id)
    expect(disk.get(asstId)?.status).toBe('stopped')
    // Its request is closed in the journal (nothing left running for it).
    expect(h.jobs.open().filter((j) => j.messageId === asstId)).toEqual([])
    // Nothing is written after close() returned, and nothing was sent or retried.
    const file = join(h.dataDir, 'db', 'messages', `${s.id}.ndjson`)
    const before = await size(file)
    await pause(500)
    expect(await size(file)).toBe(before)
    expect(chatRequests(h)).toBe(requests)
    expect([...(await onDisk(h, s.id)).values()].some((m) => m.status === 'queued')).toBe(true)
  })

  it('quitting mid-reply: how far it got is written before close() returns; the queue isn’t sent', async () => {
    h = await chatHarness('close-quit')
    h.key.value = 'sk-fake-slow_stream-closeclose0002'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Tell me about kites'))
    await streaming(h, s.id)
    await h.chat.send(s.id, h.draft('later'))
    const requests = chatRequests(h)
    await h.chat.close()
    const file = join(h.dataDir, 'db', 'messages', `${s.id}.ndjson`)
    const before = await size(file)
    const journal = join(h.dataDir, 'db', 'jobs.ndjson')
    const jBefore = await size(journal)
    await pause(500)
    expect(await size(file)).toBe(before)
    expect(await size(journal)).toBe(jBefore)
    // Quitting never sends the queued message (or the stopped one again).
    expect(chatRequests(h)).toBe(requests)
    expect([...(await onDisk(h, s.id)).values()].find((m) => m.text === 'later')?.status).toBe(
      'queued'
    )
  })

  it('never longer than its limit; replies not being stopped aren’t waited for', async () => {
    h = await chatHarness('close-limit', {}, { closeWaitMs: 300 })
    const turns = (h.chat as unknown as { turns: Map<object, Promise<void>> }).turns
    // A stopped reply that never finishes (e.g. its provider never answers the cancel).
    turns.set({ stopping: 'stop' }, new Promise(() => undefined))
    let t = Date.now()
    await h.chat.close()
    const waited = Date.now() - t
    expect(waited).toBeGreaterThanOrEqual(250)
    expect(waited).toBeLessThan(3_000)
    // One still running in the provider's background (not stopped): not waited for.
    turns.clear()
    turns.set({}, new Promise(() => undefined))
    t = Date.now()
    await h.chat.close()
    expect(Date.now() - t).toBeLessThan(250)
    turns.clear()
  })
})

describe('closing: the third review', () => {
  it('a background reply whose provider id isn’t in the journal yet is left alone (not let go)', async () => {
    h = await chatHarness('close-no-handle', {}, { closeWaitMs: 300 })
    // The provider's id never reaches the journal (as if response.created
    // hadn't been handled yet when the app closed).
    h.jobs.attach = () => new Promise(() => undefined)
    h.key.value = 'sk-fake-slow_stream-closeclose0003'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Tell me about kites'))
    const turns = (h.chat as unknown as { turns: Map<{ quitting?: boolean }, Promise<void>> }).turns
    await vi.waitFor(() => {
      if (!turns.size) throw new Error('not yet')
    })
    await pause(300)
    await h.chat.close()
    expect([...turns.keys()].every((l) => !l.quitting)).toBe(true)
  })

  it('a stopped reply whose stop can’t finish before closing is never resumed; it’s closed as stopped', async () => {
    h = await chatHarness('close-stop-hangs', {}, { closeWaitMs: 300 })
    h.key.value = 'sk-fake-slow_stream-closeclose0004'
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Tell me about kites'))
    await streaming(h, s.id)
    const asstId = reply(await h.messages(s.id))!.id
    // The cancel at the provider never answers: the stop can't finish.
    const cancel = h.openai.chat.cancel
    h.openai.chat.cancel = () => new Promise(() => undefined)
    await h.chat.stop(s.id)
    // Written down at once: the journal says it was stopped.
    const job = h.jobs.all().find((j) => j.messageId === asstId && j.op === 'chat')!
    expect(job).toMatchObject({ stopRequested: true })
    expect(job.handle).toBeTruthy()
    const t = Date.now()
    await h.chat.close()
    expect(Date.now() - t).toBeLessThan(3_000)
    h.openai.chat.cancel = cancel
    // The next start: closed (cancelled at the provider), never resumed.
    await h.restart()
    await h.chat.recover()
    await vi.waitFor(async () => {
      if (reply(await h!.messages(s.id))?.status !== 'stopped') throw new Error('not yet')
    })
    expect(h.jobs.open().filter((j) => j.messageId === asstId)).toEqual([])
    // Cancelled at the provider at the next start (the fake marks the response).
    const stored = (h.fake.responses as unknown as { stored: Map<string, { cancelled?: boolean }> })
      .stored
    expect([...stored.values()].some((r) => r.cancelled)).toBe(true)
  })

  it('a tool waiting for your OK when closing starts sends nothing afterwards', async () => {
    const f = fakeTool({ usd: 0.01 })
    h = await chatHarness(
      'close-tool-after',
      {},
      {
        tools: [f.tool],
        approvals: () => ({ addons: { 'fake-addon': 'always' } }),
        closeWaitMs: 300
      }
    )
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Please write a note about tea'))
    const card = async () => {
      const a = (await h!.messages(s.id)).find((m) => m.role === 'assistant')
      const t = a?.items?.find((i) => i.type === 'tool' && i.name === FAKE_TOOL) as
        { key: string; confirm?: { reason: string } } | undefined
      return { a, t }
    }
    await vi.waitFor(async () => {
      if ((await card()).t?.confirm?.reason !== 'approval') throw new Error('not yet')
    })
    const requests = chatRequests(h)
    await h.chat.close()
    // An OK that arrives after closing began: the tool never runs.
    const c = await card()
    await h.chat.confirm(s.id, c.a!.id, c.t!.key, true).catch(() => undefined)
    await pause(500)
    expect(f.runs).toHaveLength(0)
    expect(chatRequests(h)).toBe(requests)
  })

  it('a write that never finishes can’t hold closing past its limit', async () => {
    h = await chatHarness('close-stalled-write', {}, { closeWaitMs: 300 })
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Hello'))
    await h.idle(s.id)
    // The journal's last flush never finishes (a stalled disk).
    const flush = h.jobs.flush.bind(h.jobs)
    h.jobs.flush = () => new Promise(() => undefined)
    const t = Date.now()
    await h.chat.close()
    expect(Date.now() - t).toBeLessThan(3_000)
    h.jobs.flush = flush
  })
})
