// Quitting while images are being saved (1.9.2, item 2): an answer that's back
// is saved and counted before file writes close (Google and OpenAI's Images
// API keep nothing to fetch again). Fake servers only: no real API is ever
// called and nothing is charged. Race-free: the second image's save is held
// until the test releases it, and it's released either when close() starts
// waiting for the saves or, if it doesn't wait, once close() has returned and
// file writes are closed (what quitting does next).

import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '../src/shared/chat'
import { closeWrites, reopenWritesForTests } from '../src/main/core/write-guard'
import { chatHarness, OPENAI_CHAT, type ChatHarness } from './chat-harness'
import { harnessChanged, until } from './until'

const NB3 = { provider: 'google', model: 'gemini-nano-banana-3' }

let h: ChatHarness | undefined
afterEach(async () => {
  reopenWritesForTests()
  await h?.close()
  h = undefined
})

const reply = (ms: Message[]): Message => ms.filter((m) => m.role === 'assistant').at(-1)!

/**
 * Hold the second image's save until released; close() releases it when it
 * starts waiting for the saves (savesDone). Returns what quitting does: close,
 * then close file writes, then let the held save go on.
 */
function holdSecondSave(): { held: () => boolean; quit: () => Promise<void> } {
  const save = h!.images.save.bind(h!.images)
  let calls = 0
  let release = (): void => undefined
  const gate = new Promise<void>((r) => (release = r))
  vi.spyOn(h!.images, 'save').mockImplementation(async (img) => {
    if (++calls === 2) await gate
    return save(img)
  })
  const chat = h!.chat as unknown as { savesDone(): Promise<void> }
  const savesDone = chat.savesDone.bind(h!.chat)
  vi.spyOn(chat, 'savesDone').mockImplementation(() => {
    release()
    return savesDone()
  })
  return {
    held: () => calls >= 2,
    quit: async () => {
      h!.chat.beginClose()
      await h!.chat.close()
      // File writes close right after (quit.ts); then the held save goes on.
      const closed = closeWrites(5_000)
      release()
      await closed
    }
  }
}

describe('quitting waits for images whose answer is back (1.9.2)', () => {
  it('Direct: all three images are saved and the request counted', async () => {
    h = await chatHarness('quit-saves-direct', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.gemini.setScenario('triple')
    const s = h.chat.createSession()
    const hold = holdSecondSave()
    await h.chat.send(s.id, h.draft('a red apple', { mode: 'direct', imageModel: NB3 }))
    await until('the second image is being saved', () => hold.held(), harnessChanged(h))
    await hold.quit()
    reopenWritesForTests()
    await h.restart()
    await h.chat.recover()
    const a = reply(await h.messages(s.id))
    expect(a.status).toBe('done')
    expect(h.db.assets.list().filter((x) => x.messageId === a.id && !x.pending)).toHaveLength(3)
    const [job] = h.jobs.forMessage(a.id).filter((j) => j.op === 'image')
    expect(job.state).toBe('done')
    expect(job.maybeCharged).toBeFalsy()
    const rows = h.spend.rowsIn({ start: 0, end: Number.POSITIVE_INFINITY })
    expect(rows.filter((r) => r.jobId === job.id)).toHaveLength(1)
    expect(h.spend.today().reserved).toBeCloseTo(0, 9)
  })

  it('the chat’s create_image: all three images are saved and the call counted', async () => {
    h = await chatHarness('quit-saves-tool', {
      spending: { askAboveUsd: 100, dailyCap: { enabled: false, usd: 5 } }
    })
    h.gemini.setScenario('triple')
    const s = h.chat.createSession()
    const hold = holdSecondSave()
    await h.chat.send(
      s.id,
      h.draft('Create an image of a red apple', { chatModel: OPENAI_CHAT, imageModel: NB3 })
    )
    await until('the second image is being saved', () => hold.held(), harnessChanged(h))
    await hold.quit()
    reopenWritesForTests()
    await h.restart()
    await h.chat.recover()
    const a = reply(await h.messages(s.id))
    expect(h.db.assets.list().filter((x) => x.messageId === a.id && !x.pending)).toHaveLength(3)
    const [job] = h.jobs.forMessage(a.id).filter((j) => j.op === 'image')
    expect(job.state).toBe('done')
    expect(job.maybeCharged).toBeFalsy()
    const rows = h.spend.rowsIn({ start: 0, end: Number.POSITIVE_INFINITY })
    expect(rows.filter((r) => r.jobId === job.id)).toHaveLength(1)
  })
})
