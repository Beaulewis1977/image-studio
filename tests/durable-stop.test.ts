// Durable stop and shutdown: a reply you stop is never picked up again after a
// restart, a background reply's id is on disk before the app lets it go, a
// cancel that fails is tried again (now and at the next start), nothing is
// sent once the app is quitting, and quitting never hangs or cuts a file write
// in half. Only the fake servers: no real API is called.

import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JobJournal, type JobRecord } from '../src/main/chat/jobs'
import { messagesPath } from '../src/main/chat/session-log'
import { JsonStore } from '../src/main/core/json-store'
import {
  closeWrites,
  guardWrite,
  reopenWritesForTests,
  WritesClosedError,
  writesInFlight
} from '../src/main/core/write-guard'
import { quitApp } from '../src/main/quit'
import {
  chatHarness,
  FAKECO_CHAT,
  OPENAI_IMAGE,
  type ChatHarness,
  type HarnessSettings
} from './chat-harness'
import { makeTemp, removeTemp } from './helpers'
import {
  afterCall,
  harnessChanged,
  inFlight,
  recoverWork,
  until,
  untilClosed,
  watch
} from './until'

let h: ChatHarness | undefined
let dir: string | undefined
afterEach(async () => {
  reopenWritesForTests()
  vi.useRealTimers()
  await h?.close()
  h = undefined
  if (dir) await removeTemp(dir)
  dir = undefined
})

const CAP: HarnessSettings = { spending: { askAboveUsd: 100, dailyCap: { enabled: true, usd: 5 } } }
const FAST = { stopIdWaitMs: 2_000, closeWaitMs: 2_000, cancelRetryMs: [0, 10, 10] }

const roundOf = (x: ChatHarness, asstId: string): JobRecord | undefined =>
  x.jobs.forMessage(asstId).find((j) => j.op === 'chat')

const calls = (x: ChatHarness, re: RegExp, method = 'POST'): number =>
  x.fake.calls.filter((c) => c.method === method && re.test(c.path)).length

const POSTS = /^\/v1\/responses$/
const CANCELS = /^\/v1\/responses\/resp_\w+\/cancel$/

/**
 * A reply's stream read again (continued from where it was): GET with
 * `?stream=true` in its query string (a call's path has no query).
 */
const resumes = (x: ChatHarness): number =>
  x.fake.calls.filter(
    (c) => c.method === 'GET' && new URLSearchParams(c.query).get('stream') === 'true'
  ).length

/**
 * Calls of the OpenAI provider's resume() for this response (the reply picked
 * up again), counted from now until the test ends. A restart makes a fresh
 * provider: call it after the restart.
 */
function resumeCalls(x: ChatHarness, respId: string): () => number {
  let n = 0
  const chat = (x.registry.get('openai') as unknown as { chat: object }).chat
  watch(chat, 'resume', ([handle]) => {
    if ((handle as { id?: string } | undefined)?.id === respId) n++
  })
  return () => n
}

/** Send; wait for the reply's first request to reach the fake server. */
async function sendAndWaitPost(
  x: ChatHarness,
  text: string
): Promise<{ sid: string; asstId: string }> {
  const s = x.chat.createSession()
  const user = await x.chat.send(s.id, x.draft(text))
  let asstId = ''
  // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
  await vi.waitFor(
    async () => {
      const a = (await x.messages(s.id)).find((m) => m.replyTo === user.id)
      if (!a || calls(x, POSTS) < 1) throw new Error('not yet')
      asstId = a.id
    },
    { timeout: 10_000, interval: 5 }
  )
  return { sid: s.id, asstId }
}

async function waitText(x: ChatHarness, sid: string, asstId: string): Promise<void> {
  // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
  await vi.waitFor(
    async () => {
      const a = (await x.messages(sid)).find((m) => m.id === asstId)
      if (!a?.text) throw new Error('no text yet')
    },
    { timeout: 10_000, interval: 5 }
  )
}

describe('M1: quitting while a background reply’s id is on its way', () => {
  it('waits for the id to be written, so the next start picks the reply up (sent once)', async () => {
    h = await chatHarness('ds-late-id', CAP, { timing: FAST })
    h.key.value = 'sk-fake-slow_id-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'hello there, tell me about kites please')
    expect(roundOf(h, asstId)?.handle).toBeUndefined()
    // Quit now: close() waits for the id (it comes after 400 ms), then the process ends.
    await h.restart({ kill: true })
    const job = roundOf(h, asstId)!
    expect(job.state).toBe('running')
    expect(job.handle?.id).toMatch(/^resp_/)
    await h.chat.recover()
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      async () => {
        const m = (await h!.messages(sid)).find((x) => x.id === asstId)
        if (m?.status !== 'done') throw new Error('not done yet')
      },
      { timeout: 10_000, interval: 20 }
    )
    const a = (await h.idle(sid)).find((m) => m.id === asstId)!
    expect(a.status).toBe('done')
    expect(a.text).toBeTruthy()
    // Picked up by its id: never sent again, and counted once.
    expect(calls(h, POSTS)).toBe(1)
    expect(a.costJobs?.filter((j) => j === job.id)).toHaveLength(1)
  })

  it('an id that doesn’t come within the wait: closed as "may have been charged", never sent again', async () => {
    h = await chatHarness('ds-stuck-id', CAP, { timing: { ...FAST, closeWaitMs: 300 } })
    h.key.value = 'sk-fake-stuck_id-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'hello there, tell me about kites please')
    const t0 = Date.now()
    await h.restart({ kill: true })
    expect(Date.now() - t0).toBeLessThan(2_500)
    await h.chat.recover()
    const job = roundOf(h, asstId)!
    expect(job.state).toBe('failed')
    // Nothing can say what it cost: its whole hold is counted (1.12.1).
    expect(job.maybeCharged).toBeUndefined()
    expect(job.settle?.cost.usd).toBeCloseTo(job.hold!, 9)
    const a = (await h.messages(sid)).find((m) => m.id === asstId)!
    expect(a.status).toBe('interrupted')
    expect(a.charged).toBe('maybe')
    expect(calls(h, POSTS)).toBe(1)
  })

  it('an id counts as on disk only once its write has finished', async () => {
    dir = await makeTemp('ds-id-disk')
    const roots = { v: [dir] as string[] }
    const j = new JobJournal(join(dir, 'jobs.ndjson'), () => roots.v)
    await j.load()
    const rec = await j.begin({
      sessionId: 's',
      messageId: 'm',
      op: 'chat',
      provider: 'openai',
      model: 'x'
    })
    // The write fails (outside the allowed folders): in memory only, not on disk.
    roots.v = []
    await expect(
      j.attach(rec.id, { provider: 'openai', op: 'chat', id: 'resp_1' })
    ).rejects.toThrow()
    expect(j.get(rec.id)?.handle).toBeDefined()
    expect(j.handleOnDisk(rec.id)).toBe(false)
    expect(await j.whenHandleOnDisk(rec.id, 20)).toBe(false)
    roots.v = [dir]
    const wait = j.whenHandleOnDisk(rec.id, 2_000)
    await j.attach(rec.id, { provider: 'openai', op: 'chat', id: 'resp_1' })
    expect(await wait).toBe(true)
    expect(j.handleOnDisk(rec.id)).toBe(true)
  })
})

describe('M2 and Stop before the id: a reply you stop is never picked up again', () => {
  it('shows "Stopping…" at once, waits for a late id, then cancels by it', async () => {
    h = await chatHarness('ds-stop-early', CAP, { timing: FAST })
    h.key.value = 'sk-fake-slow_id-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'hello there, tell me about kites please')
    const stopping = h.chat.stop(sid)
    await until(
      'const a = (await h!.messages(sid)).find((m) => m.id === asstId)! expect(a.stopping).toBe(true)',
      async () => {
        const a = (await h!.messages(sid)).find((m) => m.id === asstId)!
        expect(a.stopping).toBe(true)
      },
      harnessChanged(h!)
    )
    await stopping
    const msgs = await h.idle(sid)
    const a = msgs.find((m) => m.id === asstId)!
    expect(a.status).toBe('stopped')
    expect(a.stopping).toBeUndefined()
    const job = roundOf(h, asstId)!
    expect(job.handle?.id).toMatch(/^resp_/)
    expect(job.stopRequested).toBeGreaterThan(0)
    expect(calls(h, CANCELS)).toBe(1)
  })

  it('Stop then quit before its cancel finished: the next start doesn’t resume it, cancels it and reads its cost back', async () => {
    h = await chatHarness('ds-stop-quit', CAP, { timing: FAST })
    h.key.value = 'sk-fake-slow_usage-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'hello there, tell me about kites please')
    await waitText(h, sid, asstId)
    const jobsPath = h.jobs.path
    const msgPath = messagesPath(h.dataDir, sid)
    // The files as they are the moment Stop has written its mark (before its
    // cancel and read-back): what a quit right then leaves on disk.
    await h.chat.stop(sid)
    const atStop = { jobs: await readFile(jobsPath, 'utf8'), msgs: await readFile(msgPath, 'utf8') }
    expect(atStop.jobs).toContain('"stopRequested"')
    await h.idle(sid)
    const cancelsBefore = calls(h, CANCELS)
    await h.restart({
      kill: true,
      before: async () => {
        await writeFile(jobsPath, atStop.jobs)
        await writeFile(msgPath, atStop.msgs)
      }
    })
    expect(roundOf(h, asstId)!.state).toBe('running')
    const resumed = resumeCalls(h, roundOf(h, asstId)!.handle!.id)
    const work = recoverWork(h.chat)
    await h.chat.recover()
    // Everything the start began has finished: it was never picked up again
    // (no resume() for it, no stream read again).
    await work.ended('every check the restart started')
    expect(resumed()).toBe(0)
    expect(resumes(h)).toBe(0)
    // Counted, then its hold let go (in that order).
    await until(
      'expect(roundOf(h!, asstId)!.settle?.cost.usd).toBeGreaterThan(0) expect(h!.spend.today().reserved).toBe(0)',
      () => {
        expect(roundOf(h!, asstId)!.settle?.cost.usd).toBeGreaterThan(0)
        expect(h!.spend.today().reserved).toBe(0)
      },
      harnessChanged(h!)
    )
    const a = (await h.messages(sid)).find((m) => m.id === asstId)!
    expect(a.status).toBe('stopped')
    // Never sent again.
    expect(calls(h, POSTS)).toBe(1)
    // The read-back counted its real cost once, and nothing stays held.
    expect(h.spend.today().spent).toBeCloseTo(roundOf(h, asstId)!.settle!.cost.usd, 9)
    expect(h.spend.today().reserved).toBe(0)
    expect(calls(h, CANCELS)).toBeGreaterThanOrEqual(cancelsBefore)
  })

  it('a stop mark that fails to write isn’t kept, and quitting writes it again', async () => {
    dir = await makeTemp('ds-mark-fail')
    const roots = { v: [dir] as string[] }
    const j = new JobJournal(join(dir, 'jobs.ndjson'), () => roots.v)
    await j.load()
    const rec = await j.begin({
      sessionId: 's',
      messageId: 'm',
      op: 'chat',
      provider: 'openai',
      model: 'x'
    })
    roots.v = []
    expect(await j.markStop(rec.id)).toBe(false)
    expect(j.get(rec.id)?.stopRequested).toBeUndefined()
    roots.v = [dir]
    expect(await j.markStop(rec.id)).toBe(true)
    const again = new JobJournal(join(dir, 'jobs.ndjson'), () => roots.v)
    await again.load()
    expect(again.get(rec.id)?.stopRequested).toBeGreaterThan(0)
  })
})

describe('stop marks and ids on disk, not just in memory', () => {
  it('a Stop whose mark failed to write: quitting writes it again before the app closes', async () => {
    h = await chatHarness('ds-mark-quit', CAP, {
      timing: { ...FAST, cancelRetryMs: [0, 400, 400] }
    })
    h.key.value = 'sk-fake-cancel_down-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'hello there, tell me about kites please')
    await waitText(h, sid, asstId)
    const job = roundOf(h, asstId)!
    // Its first two writes fail (Stop tries twice).
    const mark = h.jobs.markStop.bind(h.jobs)
    let fails = 2
    h.jobs.markStop = (id) => (fails-- > 0 ? Promise.resolve(false) : mark(id))
    const stopping = h.chat.stop(sid)
    await until(
      'expect(calls(h!, CANCELS)).toBeGreaterThanOrEqual(1)',
      () => expect(calls(h!, CANCELS)).toBeGreaterThanOrEqual(1),
      harnessChanged(h!)
    )
    expect(h.jobs.stopMarkOnDisk(job.id)).toBe(false)
    // Quit while it's still stopping (its cancel is being retried).
    const jobsPath = h.jobs.path
    await h.restart({ kill: true })
    await stopping
    const onDisk = await readFile(jobsPath, 'utf8')
    expect(onDisk).toContain('"stopRequested"')
    expect(h.jobs.get(job.id)?.stopRequested).toBeGreaterThan(0)
    const resumed = resumeCalls(h, h.jobs.get(job.id)!.handle!.id)
    const work = recoverWork(h.chat)
    await h.chat.recover()
    // Everything the start began (its cancel and read-back) has ended: nothing resumed.
    await work.ended('every check the restart started')
    expect(resumed()).toBe(0)
    expect(resumes(h)).toBe(0)
  })

  it('a stop mark whose write is still under way doesn’t count as on disk', async () => {
    dir = await makeTemp('ds-mark-pending')
    const j = new JobJournal(join(dir, 'jobs.ndjson'), () => [dir!])
    await j.load()
    const rec = await j.begin({
      sessionId: 's',
      messageId: 'm',
      op: 'chat',
      provider: 'openai',
      model: 'x'
    })
    const p = j.markStop(rec.id)
    expect(j.get(rec.id)?.stopRequested).toBeGreaterThan(0)
    expect(j.stopMarkOnDisk(rec.id)).toBe(false)
    // Asked again while it's being written: the same write, not "already done".
    expect(j.markStop(rec.id)).toBe(p)
    expect(await p).toBe(true)
    expect(j.stopMarkOnDisk(rec.id)).toBe(true)
  })

  it('a wait for an id is told at once when its write fails (so quitting can write it again)', async () => {
    dir = await makeTemp('ds-id-wake')
    const roots = { v: [dir] as string[] }
    const j = new JobJournal(join(dir, 'jobs.ndjson'), () => roots.v)
    await j.load()
    const rec = await j.begin({
      sessionId: 's',
      messageId: 'm',
      op: 'chat',
      provider: 'openai',
      model: 'x'
    })
    const wait = j.whenHandleOnDisk(rec.id, 5_000)
    const t0 = Date.now()
    roots.v = []
    await expect(
      j.attach(rec.id, { provider: 'openai', op: 'chat', id: 'resp_w' })
    ).rejects.toThrow()
    expect(await wait).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1_000)
    roots.v = [dir]
    expect(await j.persistHandle(rec.id)).toBe(true)
  })

  it('an id whose write failed is written again when the app quits', async () => {
    dir = await makeTemp('ds-id-again')
    const roots = { v: [dir] as string[] }
    const path = join(dir, 'jobs.ndjson')
    const j = new JobJournal(path, () => roots.v)
    await j.load()
    const rec = await j.begin({
      sessionId: 's',
      messageId: 'm',
      op: 'chat',
      provider: 'openai',
      model: 'x'
    })
    roots.v = []
    await expect(
      j.attach(rec.id, { provider: 'openai', op: 'chat', id: 'resp_9' })
    ).rejects.toThrow()
    roots.v = [dir]
    expect(await j.persistHandle(rec.id)).toBe(true)
    const again = new JobJournal(path, () => roots.v)
    await again.load()
    expect(again.get(rec.id)?.handle?.id).toBe('resp_9')
  })

  it('a stopped reply that had already finished there: its unsaved images are fetched and saved, it stays Stopped, nothing is continued or sent again', async () => {
    // No daily cap: OpenAI chat uses its own image tool (an image in the stored response).
    h = await chatHarness('ds-settled-stop', {}, { timing: FAST })
    h.key.value = 'sk-fake-slow_usage-chattestchat2'
    // Stopped at once (before its image came).
    const { sid, asstId } = await sendAndWaitPost(h, 'Draw a red kite over the sea, please')
    const jobsPath = h.jobs.path
    const msgPath = messagesPath(h.dataDir, sid)
    await h.chat.stop(sid)
    const atStop = { jobs: await readFile(jobsPath, 'utf8'), msgs: await readFile(msgPath, 'utf8') }
    await h.idle(sid)
    const job = roundOf(h, asstId)!
    expect(job.chatMode).toBe('native')
    // As if it had completed at OpenAI before the cancel reached it (settled,
    // with an image that couldn't be saved): kept there as completed.
    h.fake.responses.stored.get(job.handle!.id)!.cancelled = false
    const rows = atStop.jobs
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { t: string; j: JobRecord })
    const last = [...rows].reverse().find((r) => r.j.id === job.id)!.j
    const settled = {
      ...last,
      settle: { cost: { lines: [], usd: 0.01, unknown: false }, final: false, at: last.createdAt },
      unsaved: true
    }
    const textAtStop = (
      JSON.parse(
        atStop.msgs
          .trim()
          .split('\n')
          .reverse()
          .find((l) => l.includes(asstId))!
      ) as { m?: { text?: string } }
    ).m?.text
    const atStopMsg = JSON.parse(
      atStop.msgs
        .trim()
        .split('\n')
        .reverse()
        .find((l) => l.includes(asstId))!
    ) as { m?: { items?: { type: string }[] } }
    expect((atStopMsg.m?.items ?? []).some((i) => i.type === 'image')).toBe(false)
    const posts = calls(h, POSTS)
    const reads = calls(h, /^\/v1\/responses\/resp_\w+$/, 'GET')
    await h.restart({
      kill: true,
      before: async () => {
        await writeFile(jobsPath, atStop.jobs + JSON.stringify({ t: 'job', j: settled }) + '\n')
        await writeFile(msgPath, atStop.msgs)
      }
    })
    await h.chat.recover()
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(() => expect(h!.jobs.get(job.id)?.state).toBe('done'), { timeout: 10_000 })
    const a = (await h.idle(sid)).find((m) => m.id === asstId)!
    // The image is saved (read back by its id)...
    const img = (a.items ?? []).find((i) => i.type === 'image')
    expect(img).toMatchObject({ status: 'done' })
    expect(h.db.assets.get((img as { assetId: string }).assetId)).toBeDefined()
    expect(calls(h, /^\/v1\/responses\/resp_\w+$/, 'GET')).toBeGreaterThan(reads)
    // ...and nothing else: still Stopped, its text as it was, counted once, nothing sent again.
    expect(a.status).toBe('stopped')
    if (textAtStop !== undefined) expect(a.text).toBe(textAtStop)
    expect(a.costJobs?.filter((x) => x === job.id)).toHaveLength(1)
    expect(calls(h, POSTS)).toBe(posts)
    expect(calls(h, CANCELS)).toBe(1)
  })
})

describe('review 2: an end is confirmed only by a read-back that says so', () => {
  it('a cancel that worked but whose read-back still says running: cancel pending (no notice), confirmed and counted at the next start', async () => {
    h = await chatHarness('ds-cancel-lag', CAP, { timing: FAST })
    h.key.value = 'sk-fake-cancel_lag-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'hello there, tell me about kites please')
    await waitText(h, sid, asstId)
    await h.chat.stop(sid)
    const a = (await h.idle(sid)).find((m) => m.id === asstId)!
    expect(a.status).toBe('stopped')
    // The cancel got through, so no "didn't reach OpenAI" notice.
    expect(a.notices?.some((n) => /Stop didn.t reach OpenAI/.test(n)) ?? false).toBe(false)
    const job = roundOf(h, asstId)!
    expect(job.cancelPending).toBe(true)
    expect(job.maybeCharged).toBe(true)
    // Not found there at the next start (it can't say): still pending, never cleared.
    const stored = h.fake.responses.stored.get(job.handle!.id)!
    h.fake.responses.stored.delete(job.handle!.id)
    const readsOf = (): number =>
      h!.fake.calls.filter((c) => c.method === 'GET' && c.path.includes(job.handle!.id)).length
    const before = readsOf()
    await h.restart()
    const work = recoverWork(h.chat)
    await h.chat.recover()
    await until(
      'expect(readsOf()).toBeGreaterThan(before)',
      () => expect(readsOf()).toBeGreaterThan(before),
      harnessChanged(h!)
    )
    // The read-back that said "not found" has been dealt with.
    await work.ended('every check the restart started')
    expect(h.jobs.get(job.id)?.cancelPending).toBe(true)
    // Back, and ended: counted once, and no more tries.
    h.fake.responses.stored.set(job.handle!.id, stored)
    await h.restart()
    await h.chat.recover()
    await until(
      'expect(h!.jobs.get(job.id)?.cancelPending).toBeUndefined() expect(h!.jobs.get(job.id)?.settle?.cost.usd).toBe…',
      () => {
        expect(h!.jobs.get(job.id)?.cancelPending).toBeUndefined()
        expect(h!.jobs.get(job.id)?.settle?.cost.usd).toBeGreaterThan(0)
      },
      harnessChanged(h!)
    )
    expect(h.spend.today().spent).toBeCloseTo(h.jobs.get(job.id)!.settle!.cost.usd, 9)
  })

  it('an image the reply’s own tool finished before Stop reached it is saved (paid for); the reply stays Stopped', async () => {
    // No daily cap: OpenAI chat uses its own image tool.
    h = await chatHarness('ds-stop-image', {}, { timing: FAST })
    h.key.value = 'sk-fake-slow_usage-chattestchat2'
    // Stopped at once, before the stream got to its image.
    const { sid, asstId } = await sendAndWaitPost(h, 'Draw a red kite over the sea, please')
    await h.chat.stop(sid)
    const a = (await h.idle(sid)).find((m) => m.id === asstId)!
    expect(a.status).toBe('stopped')
    const img = (a.items ?? []).find((i) => i.type === 'image')
    expect(img).toMatchObject({ status: 'done' })
    expect(h.db.assets.get((img as { assetId: string }).assetId)).toBeDefined()
    // Read back, never continued or sent again; nothing owed.
    expect(calls(h, POSTS)).toBe(1)
    const job = roundOf(h, asstId)!
    expect(job.imagesOwed).toBeUndefined()
    expect(job.cancelPending).toBeUndefined()
  })

  it('an owed image written the older way (stopped, cancelled, unsaved) is migrated: kept however old, and saved at the next start', async () => {
    h = await chatHarness('ds-owed-legacy', {}, { timing: FAST })
    h.key.value = 'sk-fake-slow_usage-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'Draw a red kite over the sea, please')
    const save = h.images.save.bind(h.images)
    h.images.save = () => Promise.reject(new Error('disk full'))
    await h.chat.stop(sid)
    await h.idle(sid)
    h.images.save = save
    const job = roundOf(h, asstId)!
    expect(job.imagesOwed).toBe(true)
    const jobsPath = h.jobs.path
    await h.restart({
      before: async () => {
        // As the earlier build wrote it: `unsaved` (no `imagesOwed`), 8 days old.
        const old = Date.now() - 8 * 86_400_000
        const text = (await readFile(jobsPath, 'utf8'))
          .trim()
          .split('\n')
          .map((l) => {
            const r = JSON.parse(l) as { t: string; j: JobRecord }
            if (r.j.id !== job.id) return l
            const { imagesOwed: _new, ...rest } = r.j
            return JSON.stringify({
              t: 'job',
              j: { ...rest, unsaved: true, createdAt: old, updatedAt: old }
            })
          })
          .join('\n')
        await writeFile(jobsPath, text + '\n')
      }
    })
    // Migrated on load (and kept, though over a week old).
    expect(h.jobs.get(job.id)).toMatchObject({ imagesOwed: true, state: 'cancelled' })
    expect(await readFile(jobsPath, 'utf8')).toContain('"imagesOwed":true')
    await h.chat.recover()
    await until(
      'const m = (await h!.messages(sid)).find((x) => x.id === asstId)! expect((m.items ?? []).find((i) => i.type ==…',
      async () => {
        const m = (await h!.messages(sid)).find((x) => x.id === asstId)!
        expect((m.items ?? []).find((i) => i.type === 'image')).toMatchObject({ status: 'done' })
      },
      harnessChanged(h!)
    )
    await until(
      'expect(h!.jobs.get(job.id)?.imagesOwed).toBeUndefined()',
      () => expect(h!.jobs.get(job.id)?.imagesOwed).toBeUndefined(),
      harnessChanged(h!)
    )
    expect((await h.messages(sid)).find((x) => x.id === asstId)!.status).toBe('stopped')
    expect(calls(h, POSTS)).toBe(1)
  })

  it('only that older shape is migrated (other unsaved jobs are left as they are)', async () => {
    dir = await makeTemp('ds-owed-legacy-only')
    const path = join(dir, 'jobs.ndjson')
    const t = Date.now()
    const base = {
      sessionId: 's',
      messageId: 'm',
      op: 'chat' as const,
      provider: 'openai',
      model: 'x',
      handle: { provider: 'openai', op: 'chat' as const, id: 'resp_1' },
      createdAt: t,
      updatedAt: t
    }
    const rows: JobRecord[] = [
      { ...base, id: 'legacy', state: 'cancelled', stopRequested: t, unsaved: true },
      // A fetch that failed for good (not the stop path's).
      { ...base, id: 'failed', state: 'failed', stopRequested: t, unsaved: true },
      // A settled job kept open to fetch its results (not stopped).
      { ...base, id: 'open', state: 'running', unsaved: true },
      // Already resolved.
      {
        ...base,
        id: 'resolved',
        state: 'cancelled',
        stopRequested: t,
        unsaved: true,
        resolvedAt: t
      }
    ]
    await writeFile(path, rows.map((j) => JSON.stringify({ t: 'job', j })).join('\n') + '\n')
    const j = new JobJournal(path, () => [dir!])
    await j.load()
    expect(j.get('legacy')?.imagesOwed).toBe(true)
    expect(j.get('failed')?.imagesOwed).toBeUndefined()
    expect(j.get('open')?.imagesOwed).toBeUndefined()
    expect(j.get('resolved')?.imagesOwed).toBeUndefined()
  })

  it('a finished image that can’t be saved after a Stop is kept owed and saved at a later start', async () => {
    h = await chatHarness('ds-stop-image-later', {}, { timing: FAST })
    h.key.value = 'sk-fake-slow_usage-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'Draw a red kite over the sea, please')
    // Saving fails this time.
    const save = h.images.save.bind(h.images)
    h.images.save = () => Promise.reject(new Error('disk full'))
    await h.chat.stop(sid)
    await h.idle(sid)
    h.images.save = save
    const job = roundOf(h, asstId)!
    expect(job.imagesOwed).toBe(true)
    expect(job.stopRequested).toBeGreaterThan(0)
    await h.restart()
    await h.chat.recover()
    await until(
      'const m = (await h!.messages(sid)).find((x) => x.id === asstId)! expect((m.items ?? []).find((i) => i.type ==…',
      async () => {
        const m = (await h!.messages(sid)).find((x) => x.id === asstId)!
        expect((m.items ?? []).find((i) => i.type === 'image')).toMatchObject({ status: 'done' })
      },
      harnessChanged(h!)
    )
    await until(
      'expect(h!.jobs.get(job.id)?.imagesOwed).toBeUndefined()',
      () => expect(h!.jobs.get(job.id)?.imagesOwed).toBeUndefined(),
      harnessChanged(h!)
    )
    const m = (await h.messages(sid)).find((x) => x.id === asstId)!
    expect(m.status).toBe('stopped')
    expect(calls(h, POSTS)).toBe(1)
  })

  it('the app quitting while a stopped reply’s finished image is being saved: the row that closed it says it’s owed, and the next start saves it', async () => {
    h = await chatHarness('ds-stop-image-quit', {}, { timing: FAST })
    h.key.value = 'sk-fake-slow_usage-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'Draw a red kite over the sea, please')
    // The save never finishes (the process ends first).
    h.images.save = () => new Promise(() => undefined)
    // Waits for the journal to close the round (never a time slot: 1.8.1).
    const closed = untilClosed(h.jobs, roundOf(h, asstId)!.id)
    void h.chat.stop(sid)
    await closed
    expect(roundOf(h, asstId)?.state).toBe('cancelled')
    const jobsPath = h.jobs.path
    await h.restart({ kill: true })
    // On disk, in the row that closed it.
    const rows = (await readFile(jobsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { j: JobRecord })
      .filter((r) => r.j.messageId === asstId)
    const owed = rows.find((r) => r.j.state === 'cancelled')!.j
    expect(owed.imagesOwed).toBe(true)
    // The read-back after the start saves the image, writes the reply, then
    // records that nothing is owed: the test waits for that last step itself.
    const saved = afterCall(h.jobs, 'setImagesOwed', (id) => id === owed.id)
    await h.chat.recover()
    await saved
    const m = (await h.messages(sid)).find((x) => x.id === asstId)!
    expect((m.items ?? []).find((i) => i.type === 'image')).toMatchObject({ status: 'done' })
    expect(h.jobs.forMessage(asstId).find((j) => j.op === 'chat')?.imagesOwed).toBeUndefined()
    expect(calls(h, POSTS)).toBe(1)
  })

  it('an id that arrives while the app quits during a Stop, and whose write fails, is written again', async () => {
    h = await chatHarness('ds-stop-late-id-quit', CAP, { timing: FAST })
    h.key.value = 'sk-fake-slow_id-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'hello there, tell me about kites please')
    expect(roundOf(h, asstId)?.handle).toBeUndefined()
    // The first write of its id fails.
    const jr = h.jobs as unknown as { write: (r: JobRecord, sync: boolean) => Promise<void> }
    const write = jr.write.bind(h.jobs)
    let failed = false
    jr.write = (r, sync) => {
      if (!failed && r.messageId === asstId && r.handle) {
        failed = true
        return Promise.reject(new Error('disk busy'))
      }
      return write(r, sync)
    }
    // Stop (it waits for the id), then quit at once.
    void h.chat.stop(sid)
    const jobsPath = h.jobs.path
    await h.restart({ kill: true })
    expect(failed).toBe(true)
    const onDisk = (await readFile(jobsPath, 'utf8'))
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { j: JobRecord })
      .filter((r) => r.j.messageId === asstId)
    expect(onDisk.some((r) => r.j.handle?.id?.startsWith('resp_'))).toBe(true)
    expect(roundOf(h, asstId)?.handle?.id).toMatch(/^resp_/)
  })

  it('quitting during a Stop writes an id that’s only in memory again', async () => {
    h = await chatHarness('ds-stop-id-again', CAP, {
      timing: { ...FAST, cancelRetryMs: [0, 300, 300] }
    })
    h.key.value = 'sk-fake-cancel_down-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'hello there, tell me about kites please')
    await waitText(h, sid, asstId)
    const job = roundOf(h, asstId)!
    // As if its id's write had failed: in memory, not on disk.
    const onDisk = h.jobs.handleOnDisk.bind(h.jobs)
    h.jobs.handleOnDisk = (id) => (id === job.id ? false : onDisk(id))
    const persist = vi.spyOn(h.jobs, 'persistHandle')
    void h.chat.stop(sid)
    await until(
      'expect(calls(h!, CANCELS)).toBeGreaterThanOrEqual(1)',
      () => expect(calls(h!, CANCELS)).toBeGreaterThanOrEqual(1),
      harnessChanged(h!)
    )
    await h.restart({ kill: true })
    expect(persist).toHaveBeenCalledWith(job.id)
    expect(h.jobs.get(job.id)?.handle?.id).toBe(job.handle!.id)
  })
})

describe('a job still being checked: held only on its day, and "Mark as resolved" after 7 days', () => {
  const DAY = 86_400_000
  const row = (id: string, respId: string, ageDays: number, hold: number): string => {
    const t = Date.now() - ageDays * DAY
    const j: JobRecord = {
      id,
      sessionId: 's-gone',
      messageId: `m-${id}`,
      op: 'chat',
      provider: 'openai',
      model: 'gpt-6.2-sol',
      state: 'cancelled',
      handle: { provider: 'openai', op: 'chat', id: respId, cursor: '0', data: { stored: true } },
      maybeCharged: true,
      cancelPending: true,
      stopRequested: t,
      hold,
      createdAt: t,
      updatedAt: t
    }
    return JSON.stringify({ t: 'job', j }) + '\n'
  }

  it('holds nothing against today, the month’s budgets or the credit; lists it; resolves only old ones; then no more checks, record kept', async () => {
    h = await chatHarness('ds-resolve', {
      spending: {
        askAboveUsd: 100,
        dailyCap: { enabled: true, usd: 5 },
        overall: { enabled: true, usd: 50, hardStop: false }
      }
    })
    const jobsPath = h.jobs.path
    await h.restart({
      before: async () =>
        writeFile(jobsPath, row('old-1', 'resp_old1', 9, 0.42) + row('new-1', 'resp_new1', 2, 0.3))
    })
    const first = recoverWork(h.chat)
    await h.chat.recover()
    // Asked at this start (not found there: it can't say, so still pending).
    await until(
      "expect(h!.fake.calls.filter((c) => c.path.includes('resp_old1')).length).toBeGreaterThan(0)",
      () =>
        expect(h!.fake.calls.filter((c) => c.path.includes('resp_old1')).length).toBeGreaterThan(0),
      harnessChanged(h!)
    )
    // Everything this start began has finished (both checks dealt with) before
    // anything is looked at, resolved or restarted.
    await first.ended('every check the first start began')
    // Held only on the day each was sent: nothing today, in the month's budget, or against the credit.
    expect(h.spend.today().reserved).toBe(0)
    expect(h.spend.heldNow('openai')).toBe(0)
    expect(h.spend.budgets().every((b) => b.reservedUsd === 0)).toBe(true)
    // Its own day still counts it.
    const day = h.spend.dayOf(Date.now() - 9 * DAY)
    const onItsDay = (h.spend as unknown as { dayHolds: Map<string, { day: string; usd: number }> })
      .dayHolds
    expect([...onItsDay.values()].find((x) => x.day === day)?.usd).toBeCloseTo(0.42, 9)

    const list = h.chat.pendingChecks()
    expect(list.map((c) => [c.jobId, c.canResolve, c.why, c.gone])).toEqual([
      ['old-1', true, 'cancel', true],
      ['new-1', false, 'cancel', true]
    ])
    // Too recent: refused.
    await expect(h.chat.resolvePendingCheck('new-1')).rejects.toThrow(/7 days/)
    await h.chat.resolvePendingCheck('old-1')
    expect(h.jobs.get('old-1')).toMatchObject({ resolvedAt: expect.any(Number) })
    expect(h.jobs.get('old-1')?.cancelPending).toBeUndefined()
    expect(h.chat.pendingChecks().map((c) => c.jobId)).toEqual(['new-1'])
    // The next start: the resolved one isn't checked again; the other still is.
    const before = h.fake.calls.filter((c) => c.path.includes('resp_old1')).length
    const beforeNew = h.fake.calls.filter((c) => c.path.includes('resp_new1')).length
    await h.restart()
    const work = recoverWork(h.chat)
    await h.chat.recover()
    await until(
      "expect(h!.fake.calls.filter((c) => c.path.includes('resp_new1')).length).toBeGreaterThan( beforeNew )",
      () =>
        expect(h!.fake.calls.filter((c) => c.path.includes('resp_new1')).length).toBeGreaterThan(
          beforeNew
        ),
      harnessChanged(h!)
    )
    // Every check this start began has finished: none of them asked about the resolved one.
    await work.ended('every check the restart started')
    expect(h.fake.calls.filter((c) => c.path.includes('resp_old1')).length).toBe(before)
    expect(h.jobs.get('old-1')?.resolvedAt).toBeGreaterThan(0)
    // A second "resolve" finds nothing to do.
    await expect(h.chat.resolvePendingCheck('old-1')).rejects.toThrow(/isn.t being checked/)
  })

  it('a resolved job’s record is kept however old', async () => {
    dir = await makeTemp('ds-resolved-keep')
    const t = { now: Date.now() }
    const path = join(dir, 'jobs.ndjson')
    const j = new JobJournal(
      path,
      () => [dir!],
      () => t.now
    )
    await j.load()
    const rec = await j.begin({
      sessionId: 's',
      messageId: 'm',
      op: 'chat',
      provider: 'openai',
      model: 'x'
    })
    await j.end(rec.id, 'cancelled', { maybeCharged: true, cancelPending: true })
    await j.resolve(rec.id)
    t.now += 400 * DAY
    const later = new JobJournal(
      path,
      () => [dir!],
      () => t.now
    )
    await later.load()
    expect(later.get(rec.id)).toMatchObject({ resolvedAt: expect.any(Number), state: 'cancelled' })
  })
})

describe('M3: a Stop whose cancel fails', () => {
  it('a cancel refused because the reply has already finished there (400): read back, settled normally; no retries, no cancel pending, no note', async () => {
    h = await chatHarness('ds-cancel-done', CAP, { timing: FAST })
    h.key.value = 'sk-fake-cancel_done-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'hello there, tell me about kites please')
    await waitText(h, sid, asstId)
    await h.chat.stop(sid)
    const a = (await h.idle(sid)).find((m) => m.id === asstId)!
    expect(a.status).toBe('stopped')
    expect(a.notices?.some((n) => /Stop didn.t reach OpenAI/.test(n)) ?? false).toBe(false)
    // One cancel (refused), then the read-back: no more tries.
    expect(calls(h, CANCELS)).toBe(1)
    const job = roundOf(h, asstId)!
    expect(job.cancelPending).toBeUndefined()
    // Its real cost from the read-back, counted once, and nothing left held.
    await until(
      'expect(h!.jobs.get(job.id)?.settle?.cost.usd).toBeGreaterThan(0) expect(h!.spend.today().reserved).toBe(0)',
      () => {
        expect(h!.jobs.get(job.id)?.settle?.cost.usd).toBeGreaterThan(0)
        expect(h!.spend.today().reserved).toBe(0)
      },
      harnessChanged(h!)
    )
    expect(h.spend.today().spent).toBeCloseTo(h.jobs.get(job.id)!.settle!.cost.usd, 9)
    expect(a.costJobs?.filter((x) => x === job.id)).toHaveLength(1)
    // Nothing more at the next start: not checked or cancelled again, nothing sent.
    const reads = calls(h, /^\/v1\/responses\/resp_\w+$/, 'GET')
    await h.restart()
    const work = recoverWork(h.chat)
    await h.chat.recover()
    await work.ended('every check the restart started')
    expect(calls(h, CANCELS)).toBe(1)
    expect(calls(h, /^\/v1\/responses\/resp_\w+$/, 'GET')).toBe(reads)
    expect(calls(h, POSTS)).toBe(1)
    expect(h.chat.pendingChecks()).toEqual([])
  })

  it('is tried again; if it never gets through, a notice, its whole hold, and the next start cancels it and counts its cost', async () => {
    h = await chatHarness('ds-cancel-down', CAP, { timing: FAST })
    h.key.value = 'sk-fake-cancel_down-chattestchat2'
    const { sid, asstId } = await sendAndWaitPost(h, 'hello there, tell me about kites please')
    await waitText(h, sid, asstId)
    await h.chat.stop(sid)
    const msgs = await h.idle(sid)
    const a = msgs.find((m) => m.id === asstId)!
    expect(a.status).toBe('stopped')
    expect(a.notices?.some((n) => /Stop didn.t reach OpenAI/.test(n))).toBe(true)
    // Three tries now, all refused.
    expect(calls(h, CANCELS)).toBe(3)
    const job = roundOf(h, asstId)!
    expect(job.maybeCharged).toBe(true)
    expect(job.stopRequested).toBeGreaterThan(0)
    expect(job.cancelPending).toBe(true)
    const full =
      job.holdParts!.fixed + job.holdParts!.perToken * job.holdParts!.tokens + job.holdParts!.image
    expect(job.hold).toBeCloseTo(full, 9)
    expect(h.spend.today().reserved).toBeCloseTo(full, 9)
    // Retry never picks the stopped one up again (a new request, after your
    // OK): once the chat is idle, no resume() for it and no stream read again.
    const resumed = resumeCalls(h, job.handle!.id)
    await h.chat.retry(sid, asstId).catch(() => undefined)
    await h.idle(sid)
    expect(resumed()).toBe(0)
    expect(resumes(h)).toBe(0)
    // The next start: still running there, so it's cancelled (the 4th try
    // works) and its real cost read back and counted once.
    const posts = calls(h, POSTS)
    await h.restart()
    await h.chat.recover()
    await until(
      'expect(h!.jobs.get(job.id)?.settle?.cost.usd).toBeGreaterThan(0)',
      () => {
        expect(h!.jobs.get(job.id)?.settle?.cost.usd).toBeGreaterThan(0)
      },
      harnessChanged(h!)
    )
    expect(calls(h, CANCELS)).toBe(4)
    expect(calls(h, POSTS)).toBe(posts)
    // Confirmed ended: no more tries at later starts.
    await until(
      'expect(h!.jobs.get(job.id)?.cancelPending).toBeUndefined()',
      () => expect(h!.jobs.get(job.id)?.cancelPending).toBeUndefined(),
      harnessChanged(h!)
    )
    await h.restart()
    const work = recoverWork(h.chat)
    await h.chat.recover()
    await work.ended('every check the restart started')
    expect(calls(h, CANCELS)).toBe(4)
  })

  it('a stopped job whose cancel isn’t confirmed is "may have been charged" even with nothing held, and is never dropped as old', async () => {
    dir = await makeTemp('ds-pending-keep')
    const t = { now: Date.now() }
    const path = join(dir, 'jobs.ndjson')
    const j = new JobJournal(
      path,
      () => [dir!],
      () => t.now
    )
    await j.load()
    const rec = await j.begin({
      sessionId: 's',
      messageId: 'm',
      op: 'chat',
      provider: 'openai',
      model: 'x'
    })
    await j.attach(rec.id, { provider: 'openai', op: 'chat', id: 'resp_1' })
    const other = await j.begin({
      sessionId: 's',
      messageId: 'm2',
      op: 'chat',
      provider: 'openai',
      model: 'x'
    })
    await j.end(other.id, 'cancelled')
    // Nothing held (an unknown price, say), cancel not confirmed.
    const { PaidWork } = await import('../src/main/chat/paid-work')
    const { SpendLedger } = await import('../src/main/chat/spend')
    const spend = new SpendLedger(SpendLedger.pathIn(dir), () => [dir!])
    const paid = new PaidWork(
      { settings: () => ({}) as never, spend, jobs: j, db: {} as never },
      { patch: () => undefined, saveSession: () => undefined, now: () => t.now }
    )
    await paid.endPaid(j.get(rec.id)!, 'cancelled', 0, undefined, undefined, false, true)
    expect(j.get(rec.id)).toMatchObject({ maybeCharged: true, cancelPending: true })
    // Eight days later: the other finished job goes, this one stays.
    t.now += 8 * 86_400_000
    const later = new JobJournal(
      path,
      () => [dir!],
      () => t.now
    )
    await later.load()
    expect(later.get(other.id)).toBeUndefined()
    expect(later.get(rec.id)).toMatchObject({ cancelPending: true, handle: { id: 'resp_1' } })
  })
})

describe('M4: nothing is sent while the app is quitting', () => {
  /** The reply's run (the one that wrote the request down) has ended: nothing more can be sent from it. */
  const runEnded = (x: ChatHarness, sid: string): Promise<void> =>
    until(
      'the reply’s run to end',
      () => !(x.chat as unknown as { rts: Map<string, { live?: unknown }> }).rts.get(sid)?.live,
      harnessChanged(x)
    )

  /** close() starts right after the next journal entry matching `which` is written. */
  function quitAfterBegin(
    x: ChatHarness,
    which: (j: Parameters<JobJournal['begin']>[0]) => boolean
  ): void {
    const begin = x.jobs.begin.bind(x.jobs)
    x.jobs.begin = async (j) => {
      const r = await begin(j)
      if (which(j)) void x.chat.close()
      return r
    }
  }

  it('from the moment quitting starts (before the phone or anything else closes), nothing new is sent', async () => {
    h = await chatHarness('ds-begin-close', CAP)
    h.chat.beginClose()
    const s = h.chat.createSession()
    const pumps = inFlight(h.chat, 'pump')
    await h.chat.send(s.id, h.draft('hello there'))
    // What sends the next message (the queue's pump) has run and ended, and so
    // has any reply it started (the pump doesn't wait for that).
    expect(pumps.started).toBeGreaterThan(0)
    await pumps.ended('the queue to be looked at')
    await runEnded(h, s.id)
    expect(calls(h, POSTS)).toBe(0)
    expect(h.jobs.all()).toHaveLength(0)
  })

  it('a chat round written down as the app starts quitting isn’t sent', async () => {
    h = await chatHarness('ds-quit-chat', CAP)
    quitAfterBegin(h, (j) => j.op === 'chat')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('hello there'))
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(() => expect(h!.jobs.all().some((j) => j.state === 'cancelled')).toBe(true), {
      timeout: 10_000
    })
    await runEnded(h, s.id)
    expect(calls(h, POSTS)).toBe(0)
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(() => expect(h!.spend.today().reserved).toBe(0), { timeout: 10_000 })
  })

  it('a Direct request written down as the app starts quitting isn’t sent', async () => {
    h = await chatHarness('ds-quit-direct', CAP)
    quitAfterBegin(h, (j) => j.op === 'image')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('A boat', { mode: 'direct', imageModel: OPENAI_IMAGE }))
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(() => expect(h!.jobs.all().some((j) => j.state === 'cancelled')).toBe(true), {
      timeout: 10_000
    })
    await runEnded(h, s.id)
    expect(calls(h, /^\/v1\/images\//)).toBe(0)
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(() => expect(h!.spend.today().reserved).toBe(0), { timeout: 10_000 })
  })

  it('an app tool call written down as the app starts quitting isn’t run', async () => {
    h = await chatHarness('ds-quit-tool', CAP)
    quitAfterBegin(h, (j) => j.op === 'image' && !!j.key)
    const s = h.chat.createSession()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a sailboat', { chatModel: FAKECO_CHAT, imageModel: OPENAI_IMAGE })
    )
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(
      () =>
        expect(h!.jobs.all().some((j) => j.op === 'image' && j.state === 'cancelled')).toBe(true),
      { timeout: 10_000 }
    )
    await runEnded(h, s.id)
    expect(calls(h, /^\/v1\/images\//)).toBe(0)
    expect(h.fakeco.chats).toHaveLength(1)
    // eslint-disable-next-line no-restricted-syntax -- kept in 1.8.4: an explicit limit, not the 1 s default (move it to until() when this test changes)
    await vi.waitFor(() => expect(h!.spend.today().reserved).toBe(0), { timeout: 10_000 })
  })
})

describe('M5: quitting has a time limit and never cuts a file write in half', () => {
  const steps = (o: { run: () => Promise<void>; order: string[] }) => ({
    hide: () => o.order.push('hide'),
    run: o.run,
    closeWrites: (ms: number) => closeWrites(ms),
    warn: (m: string) => o.order.push(`warn: ${m}`),
    exit: (forced: boolean) => o.order.push(forced ? 'exit forced' : 'exit')
  })

  it('a step that never finishes: the app exits after the limit', async () => {
    vi.useFakeTimers()
    const order: string[] = []
    const done = quitApp(steps({ run: () => new Promise(() => undefined), order }), 10_000)
    await vi.advanceTimersByTimeAsync(9_999)
    expect(order).toEqual(['hide'])
    await vi.advanceTimersByTimeAsync(1)
    expect(await done).toBe('forced')
    expect(order.at(-1)).toBe('exit forced')
  })

  it('the window hides first; a quick quit exits normally', async () => {
    const order: string[] = []
    expect(await quitApp(steps({ run: async () => undefined, order }), 10_000)).toBe('clean')
    expect(order).toEqual(['hide', 'exit'])
  })

  it('a settings write under way at the limit finishes before the app exits; one after it is skipped', async () => {
    dir = await makeTemp('ds-write-guard')
    const path = join(dir, 'settings.json')
    const store = new JsonStore(path, [dir], () => ({ theme: 'light', n: 0 }))
    await store.load()
    store.set({ theme: 'dark', n: 1 })
    await store.flush()
    // A write that's slow to finish (a stand-in for a big file): under way at the limit.
    let release!: () => void
    const slow = guardWrite(async () => {
      await new Promise<void>((r) => (release = r))
      await writeFile(path, JSON.stringify({ theme: 'dark', n: 2 }))
    })
    const order: string[] = []
    const quit = quitApp(steps({ run: () => new Promise(() => undefined), order }), 20, 5_000)
    // eslint-disable-next-line no-restricted-syntax -- the clock is what's tested: 60 ms is past the 20 ms quit limit (timers fire in order)
    await new Promise((r) => setTimeout(r, 60))
    // Past the limit, but the write under way holds the exit.
    expect(order).toContain('hide')
    expect(order.some((o) => o.startsWith('exit'))).toBe(false)
    expect(writesInFlight()).toBe(1)
    // A new write now is refused before it touches anything (no temp file either).
    store.set({ theme: 'light', n: 3 })
    await expect(store.flush()).rejects.toBeInstanceOf(WritesClosedError)
    release()
    await slow
    expect(await quit).toBe('forced')
    expect(order.at(-1)).toBe('exit forced')
    // The write under way finished whole; the one after it was skipped.
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({ theme: 'dark', n: 2 })
    expect((await readdir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([])
  })

  it('journal rows are guarded too: one under way is waited for, one after the cutoff is refused', async () => {
    dir = await makeTemp('ds-append-guard')
    const { appendNdjson } = await import('../src/main/core/ndjson')
    const path = join(dir, 'rows.ndjson')
    const a = appendNdjson(path, [{ n: 1 }], [dir], true)
    expect(writesInFlight()).toBe(1)
    const closed = closeWrites(5_000)
    await a
    expect(await closed).toBe(true)
    await expect(appendNdjson(path, [{ n: 2 }], [dir], true)).rejects.toBeInstanceOf(
      WritesClosedError
    )
    expect(await readFile(path, 'utf8')).toBe('{"n":1}\n')
  })

  it('a new file (sidecar, export) appears under its name only when complete, and never over one', async () => {
    dir = await makeTemp('ds-new-file')
    const { writeNewFile } = await import('../src/main/core/file-moves')
    const path = join(dir, 'export.png')
    await writeNewFile(path, Buffer.from('whole file'))
    expect(await readFile(path, 'utf8')).toBe('whole file')
    await expect(writeNewFile(path, Buffer.from('other'))).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readFile(path, 'utf8')).toBe('whole file')
    // No part file left behind.
    expect(await readdir(dir)).toEqual(['export.png'])
  })

  it('a write that never finishes (a disk that stopped answering) can’t hold the exit forever', async () => {
    let release!: () => void
    void guardWrite(() => new Promise<void>((r) => (release = r)))
    const order: string[] = []
    expect(await quitApp(steps({ run: async () => undefined, order }), 10_000, 30)).toBe('clean')
    expect(order.some((o) => /still under way/.test(o))).toBe(true)
    expect(order.at(-1)).toBe('exit')
    release()
  })
})
