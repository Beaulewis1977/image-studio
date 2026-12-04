// 1.7.2: a reply picked up after a restart that OpenAI keeps "queued". OpenAI
// documents no time limit for it (background guide, read 2026-12-03), so the
// app keeps checking and never cancels by itself; after 2 minutes queued the
// card says so, and the note goes as soon as OpenAI starts on it or the reply
// ends. Stop stays exactly as before. Only the fake servers: no real API.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JobRecord } from '../src/main/chat/jobs'
import { QUEUED_NOTE, QUEUED_NOTE_MS, resumeChat } from '../src/main/providers/openai/responses'
import type { OpenAIClient } from '../src/main/providers/openai/client'
import type { ChatContext, ChatEvent, ChatRequest } from '../src/main/providers/types'
import { chatHarness, type ChatHarness, type HarnessSettings } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  vi.useRealTimers()
  await h?.close()
  h = undefined
})

describe('resumeChat: the queued note', () => {
  const done = {
    id: 'resp_q',
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'Here you go.' }] }],
    usage: { input_tokens: 10, output_tokens: 5 }
  }
  /** A stub client answering each check with the next status (the last one repeats). */
  function client(statuses: string[]): { c: OpenAIClient; asked: string[] } {
    const asked: string[] = []
    let i = 0
    const c = {
      request: async (method: string, path: string) => {
        asked.push(`${method} ${path}`)
        const s = statuses[Math.min(i++, statuses.length - 1)]
        return s === 'completed' ? done : { id: 'resp_q', status: s, output: [], usage: null }
      }
    } as unknown as OpenAIClient
    return { c, asked }
  }
  function run(c: OpenAIClient, abort = new AbortController()) {
    const events: ChatEvent[] = []
    const ctx: ChatContext = {
      signal: abort.signal,
      emit: (e) => events.push(e),
      onJob: async () => undefined
    }
    const req = {
      model: 'gpt-6.2-sol',
      instructions: '',
      context: [],
      tools: [],
      resumable: true
    } as unknown as ChatRequest
    const p = resumeChat(c, { provider: 'openai', op: 'chat', id: 'resp_q' }, req, ctx)
    return { p, events, abort }
  }
  const notes = (events: ChatEvent[]) =>
    events.filter((e) => e.type === 'notice' && e.text === QUEUED_NOTE)

  it('no note before 2 minutes; one at 2 minutes; never a cancel or a second request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    const { c, asked } = client(['queued'])
    const { p, events, abort } = run(c)
    p.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(QUEUED_NOTE_MS - 20_000)
    expect(notes(events).filter((e) => !('gone' in e))).toEqual([])
    await vi.advanceTimersByTimeAsync(40_000)
    expect(notes(events)).toEqual([{ type: 'notice', text: QUEUED_NOTE }])
    // Still queued long after: said once, and only checks (GET) are sent.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(notes(events)).toEqual([{ type: 'notice', text: QUEUED_NOTE }])
    expect(asked.every((a) => a === 'GET /responses/resp_q')).toBe(true)
    abort.abort()
    await expect(p).rejects.toThrow()
  })

  it('taken off as soon as OpenAI starts on it; never shown while it works, however long', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    // Queued about 2.5 minutes (checks every 2 → 15 s), then in progress for good.
    const { c } = client([...Array(14).fill('queued'), 'in_progress'])
    const { p, events, abort } = run(c)
    p.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(QUEUED_NOTE_MS + 20_000)
    expect(notes(events)[0]).toEqual({ type: 'notice', text: QUEUED_NOTE })
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(notes(events)).toEqual([
      { type: 'notice', text: QUEUED_NOTE },
      { type: 'notice', text: QUEUED_NOTE, gone: true }
    ])
    abort.abort()
    await expect(p).rejects.toThrow()
  })

  it('taken off when the reply ends: finished, or stopped', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    const fin = client([...Array(14).fill('queued'), 'completed'])
    const a = run(fin.c)
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await expect(a.p).resolves.toBeTruthy()
    expect(notes(a.events).at(-1)).toEqual({ type: 'notice', text: QUEUED_NOTE, gone: true })

    const stop = client(['queued'])
    const b = run(stop.c)
    b.p.catch(() => undefined)
    await vi.advanceTimersByTimeAsync(QUEUED_NOTE_MS + 20_000)
    b.abort.abort()
    await expect(b.p).rejects.toThrow()
    expect(notes(b.events).at(-1)).toEqual({ type: 'notice', text: QUEUED_NOTE, gone: true })
    // The app never cancels by itself: the provider's own Stop path does that.
    expect(stop.asked.every((x) => x.startsWith('GET '))).toBe(true)
  })
})

describe('a resumed reply OpenAI keeps queued (fake server)', () => {
  const CAP: HarnessSettings = {
    spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } }
  }
  const FAST = { stopIdWaitMs: 2_000, closeWaitMs: 2_000, cancelRetryMs: [0, 10, 10] }
  const POSTS = /^\/v1\/responses$/
  const CANCELS = /^\/v1\/responses\/resp_\w+\/cancel$/
  const calls = (x: ChatHarness, re: RegExp): number =>
    x.fake.calls.filter((c) => c.method === 'POST' && re.test(c.path)).length
  const roundOf = (x: ChatHarness, id: string): JobRecord | undefined =>
    x.jobs.forMessage(id).find((j) => j.op === 'chat')

  /** A reply cut off by a close right after OpenAI took it, picked up again and held queued. */
  async function queuedAfterRestart(name: string) {
    h = await chatHarness(name, CAP, { timing: FAST, queuedNoteMs: 0 })
    h.key.value = 'sk-fake-slow_queue-chattestchat2'
    const s = h.chat.createSession()
    const user = await h.chat.send(s.id, h.draft('hello there, tell me about kites please'))
    let asstId = ''
    await vi.waitFor(
      async () => {
        const a = (await h!.messages(s.id)).find((m) => m.replyTo === user.id)
        if (!a || !roundOf(h!, a.id)?.handle) throw new Error('not yet')
        asstId = a.id
      },
      { timeout: 10_000, interval: 5 }
    )
    h.fake.responses.queueHold = true
    await h.restart({ kill: true })
    await h.chat.recover()
    const note = async () => (await h!.messages(s.id)).find((m) => m.id === asstId)
    await vi.waitFor(
      async () => {
        if (!(await note())?.notices?.includes(QUEUED_NOTE)) throw new Error('no note yet')
      },
      { timeout: 10_000, interval: 10 }
    )
    return { sid: s.id, asstId, note }
  }

  it('the note shows while queued; Stop cancels it at OpenAI once, nothing is sent again', async () => {
    const { sid, asstId, note } = await queuedAfterRestart('q172-stop')
    expect((await note())?.status).toBe('streaming')
    const job = roundOf(h!, asstId)!
    await h!.chat.stop(sid)
    const a = (await h!.idle(sid)).find((m) => m.id === asstId)!
    // Stop as before: stopped, "may have been charged", cancelled once, never sent again.
    expect(a.status).toBe('stopped')
    expect(a.charged).toBe('maybe')
    expect(a.notices ?? []).not.toContain(QUEUED_NOTE)
    expect(calls(h!, CANCELS)).toBe(1)
    expect(calls(h!, POSTS)).toBe(1)
    // Its hold stays what Stop keeps for it (the note changes nothing there).
    expect(h!.spend.today().reserved).toBeCloseTo(roundOf(h!, asstId)!.hold ?? job.hold!, 9)
  })

  it('released: it finishes once, counted once, and the note goes', async () => {
    const { sid, asstId } = await queuedAfterRestart('q172-release')
    h!.fake.responses.queueHold = false
    await vi.waitFor(
      async () => {
        const m = (await h!.messages(sid)).find((x) => x.id === asstId)
        if (m?.status !== 'done') throw new Error('not done yet')
      },
      { timeout: 20_000, interval: 20 }
    )
    const a = (await h!.idle(sid)).find((m) => m.id === asstId)!
    expect(a.text).toBeTruthy()
    expect(a.notices ?? []).not.toContain(QUEUED_NOTE)
    expect(calls(h!, POSTS)).toBe(1)
    expect(calls(h!, CANCELS)).toBe(0)
    const job = roundOf(h!, asstId)!
    expect(a.costJobs?.filter((j) => j === job.id)).toHaveLength(1)
  })
})
