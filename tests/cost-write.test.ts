// A cost that can't be written to the jobs journal (1.9.2, item 4): the spend
// record is the proof a request was counted. The request is counted all the
// same, and at the next start a job whose cost is in the spend record is
// closed as done, never "may have been charged". Fake servers only: no real
// API is ever called and nothing is charged.

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import type { JobRecord } from '../src/main/chat/jobs'
import { chatHarness, GEMINI_IMAGE, type ChatHarness } from './chat-harness'

let h: ChatHarness | undefined
afterEach(async () => {
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!
const rows = (jobId: string) =>
  h!.spend.rowsIn({ start: 0, end: Number.POSITIVE_INFINITY }).filter((r) => r.jobId === jobId)
const CAP_OFF = { spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } } }

/** The journal can't be written for a job of this kind once its cost is in it (locked, say). */
function lockJournalAtCost(op: JobRecord['op']): void {
  const jobs = h!.jobs as unknown as { write(j: JobRecord, sync: boolean): Promise<void> }
  const write = jobs.write.bind(h!.jobs)
  vi.spyOn(jobs, 'write').mockImplementation((j, sync) =>
    j.op === op && j.settle
      ? Promise.reject(new Error('EBUSY: resource busy or locked'))
      : write(j, sync)
  )
}

describe('a cost the journal can’t take is counted all the same (1.9.2)', () => {
  it('Direct image: counted in the session; after a restart its job is closed as done (not “may have been charged”)', async () => {
    h = await chatHarness('cost-write-direct', CAP_OFF)
    lockJournalAtCost('image')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: GEMINI_IMAGE }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    expect((a.items ?? []).filter((i) => i.type === 'image' && i.status === 'done')).toHaveLength(1)
    const [job] = h.jobs.forMessage(a.id).filter((j) => j.op === 'image')
    expect(rows(job.id)).toHaveLength(1)
    const usd = rows(job.id)[0].usd
    expect(usd).toBeGreaterThan(0)
    expect(h.spend.today().spent).toBeCloseTo(usd, 9)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
    // The next start: the journal has the job open with no cost; the spend record has it.
    await h.restart()
    await h.chat.recover()
    const after = h.jobs.get(job.id)!
    expect(after.state).toBe('done')
    expect(after.maybeCharged).toBeFalsy()
    expect(rows(job.id)).toHaveLength(1)
    expect(h.spend.today().spent).toBeCloseTo(usd, 9)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
    expect(reply(await h.messages(s.id)).status).toBe('done')
  })

  it('a chat step with no id to read back: the same', async () => {
    h = await chatHarness('cost-write-chat', { ...CAP_OFF, advanced: { resumableChats: false } })
    lockJournalAtCost('chat')
    const s = h.chat.createSession()
    await h.chat.send(s.id, h.draft('Say hi', { mode: 'general' }))
    const a = reply(await h.idle(s.id))
    expect(a.status).toBe('done')
    const [job] = h.jobs.forMessage(a.id).filter((j) => j.op === 'chat')
    expect(rows(job.id)).toHaveLength(1)
    await h.restart()
    await h.chat.recover()
    expect(h.jobs.get(job.id)!.state).toBe('done')
    expect(h.jobs.get(job.id)!.maybeCharged).toBeFalsy()
    expect(rows(job.id)).toHaveLength(1)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })
})
