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
import { join } from 'node:path'
import { dropWorkingNotes } from '../src/shared/chat'
import { SessionLog } from '../src/main/chat/session-log'
import { chatHarness, type ChatHarness, type HarnessSettings } from './chat-harness'
import { makeTemp, removeTemp } from './helpers'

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
    expect(notes(events)).toEqual([])
    await vi.advanceTimersByTimeAsync(40_000)
    expect(notes(events)).toEqual([{ type: 'notice', text: QUEUED_NOTE, whileWorking: true }])
    // Still queued long after: said once, and only checks (GET) are sent.
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(notes(events)).toEqual([{ type: 'notice', text: QUEUED_NOTE, whileWorking: true }])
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
    expect(notes(events)[0]).toEqual({ type: 'notice', text: QUEUED_NOTE, whileWorking: true })
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(notes(events)).toEqual([
      { type: 'notice', text: QUEUED_NOTE, whileWorking: true },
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

describe('P3: a note is taken off only if it was shown', () => {
  it('a reply never queued 2 minutes sends no note event at all (not even a removal)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    const statuses = [...Array(5).fill('queued'), ...Array(5).fill('in_progress'), 'completed']
    const c = {
      request: async () => {
        const st = statuses.shift() ?? 'completed'
        return st === 'completed'
          ? {
              id: 'resp_q',
              status: 'completed',
              output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hi.' }] }],
              usage: { input_tokens: 1, output_tokens: 1 }
            }
          : { id: 'resp_q', status: st, output: [], usage: null }
      }
    } as unknown as OpenAIClient
    const events: ChatEvent[] = []
    const p = resumeChat(
      c,
      { provider: 'openai', op: 'chat', id: 'resp_q' },
      { model: 'gpt-6.2-sol', instructions: '', context: [], tools: [], resumable: true } as never,
      {
        signal: new AbortController().signal,
        emit: (e) => events.push(e),
        onJob: async () => undefined
      }
    )
    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await expect(p).resolves.toBeTruthy()
    expect(events.filter((e) => e.type === 'notice')).toEqual([])
  })

  it('the app never changes a reply’s state for a removal (Sending… stays Sending…)', async () => {
    h = await chatHarness('q172-p3')
    const s = h.chat.createSession()
    const chat = h.chat as unknown as {
      open(sid: string): Promise<{ log: SessionLog }>
      chatContext(
        sid: string,
        rt: unknown,
        asstId: string,
        live: unknown,
        jobId: string,
        req: unknown
      ): ChatContext
    }
    const rt = await chat.open(s.id)
    const base = {
      sessionId: s.id,
      role: 'assistant' as const,
      createdAt: 1,
      updatedAt: 1,
      text: '',
      items: []
    }
    rt.log.put({ ...base, id: 'a1', status: 'sending' })
    rt.log.put({
      ...base,
      id: 'a2',
      status: 'sending',
      notices: [QUEUED_NOTE],
      workingNotices: [QUEUED_NOTE]
    })
    await rt.log.flush()
    const live = { abort: new AbortController() }
    const ctx = (id: string) =>
      chat.chatContext(s.id, rt, id, live, 'job', {
        chatModel: { provider: 'openai', model: 'gpt-6.2-sol' },
        prompt: 'hi'
      })
    // No note there: nothing is written, the reply is still sending.
    ctx('a1').emit({ type: 'notice', text: QUEUED_NOTE, gone: true })
    expect(rt.log.get('a1')).toMatchObject({ status: 'sending', updatedAt: 1 })
    // There: taken off, and still sending.
    ctx('a2').emit({ type: 'notice', text: QUEUED_NOTE, gone: true })
    expect(rt.log.get('a2')).toMatchObject({ status: 'sending' })
    expect(rt.log.get('a2')?.notices).toBeUndefined()
    expect(rt.log.get('a2')?.workingNotices).toBeUndefined()
  })
})

describe('a note that held only while the reply worked goes however it ends', () => {
  it('every way a reply stops working drops it (and keeps the other notes)', () => {
    const m = {
      id: 'a',
      sessionId: 's',
      role: 'assistant' as const,
      createdAt: 1,
      updatedAt: 1,
      text: '',
      status: 'streaming' as const,
      notices: ['Resumed.', QUEUED_NOTE],
      workingNotices: [QUEUED_NOTE]
    }
    expect(dropWorkingNotes(m)).toBe(m)
    expect(dropWorkingNotes({ ...m, status: 'sending' })).toEqual({ ...m, status: 'sending' })
    for (const status of ['done', 'stopped', 'interrupted', 'failed'] as const)
      expect(dropWorkingNotes({ ...m, status })).toEqual({
        ...m,
        status,
        notices: ['Resumed.'],
        workingNotices: undefined
      })
  })

  it('a chat log opened after a crash: the reply is interrupted, the note gone', async () => {
    const dir = await makeTemp('q172-log')
    try {
      const path = join(dir, 'm.ndjson')
      const l = await SessionLog.open(path, () => [dir])
      l.put({
        id: 'a',
        sessionId: 's',
        role: 'assistant',
        createdAt: 1,
        updatedAt: 1,
        text: '',
        status: 'streaming',
        notices: [QUEUED_NOTE],
        workingNotices: [QUEUED_NOTE]
      })
      await l.close()
      const again = await SessionLog.open(path, () => [dir])
      expect(again.get('a')).toMatchObject({ status: 'interrupted' })
      expect(again.get('a')?.notices).toBeUndefined()
      await again.close()
    } finally {
      await removeTemp(dir)
    }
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
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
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
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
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
    // What Stop keeps for it is counted (1.12.1; the note changes nothing there).
    expect(h!.spend.today().spent).toBeCloseTo(roundOf(h!, asstId)!.hold ?? job.hold!, 9)
    expect(h!.spend.today().reserved).toBe(0)
  })

  it('stopped, then the app closed before the stop finished: at the next start it’s stopped without the note', async () => {
    // What a crash leaves: your Stop written down, the reply still "under way"
    // with the note on it, and no run to take it off.
    h = await chatHarness('q172-closestopped', CAP, { timing: FAST })
    const s = h.chat.createSession()
    const rec = await h.jobs.begin({
      sessionId: s.id,
      messageId: 'a1',
      op: 'chat',
      provider: 'openai',
      model: 'gpt-6.2-sol',
      hold: 0.01
    })
    await h.jobs.attach(rec.id, { provider: 'openai', op: 'chat', id: 'resp_gone' })
    await h.jobs.markStop(rec.id)
    const rt = await (
      h.chat as unknown as { open(sid: string): Promise<{ log: SessionLog }> }
    ).open(s.id)
    rt.log.put({
      id: 'a1',
      sessionId: s.id,
      role: 'assistant',
      createdAt: 1,
      updatedAt: 1,
      text: '',
      status: 'streaming',
      jobId: rec.id,
      notices: ['Picked up again.', QUEUED_NOTE],
      workingNotices: [QUEUED_NOTE]
    })
    await rt.log.flush()
    await h.restart({ kill: true })
    await h.chat.recover()
    const a = (await h.idle(s.id)).find((m) => m.id === 'a1')!
    expect(a.status).toBe('stopped')
    expect(a.notices).toEqual(['Picked up again.'])
    expect(a.workingNotices).toBeUndefined()
    expect(calls(h, POSTS)).toBe(0)
  })

  it('released: it finishes once, counted once, and the note goes', async () => {
    const { sid, asstId } = await queuedAfterRestart('q172-release')
    h!.fake.responses.queueHold = false
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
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
