// Browser test (1.7.2) over the in-memory stub: a reply OpenAI keeps queued
// shows its note with Stop there; the note goes when the app takes it off
// (the test does that through the stub, no timers), and Stop still stops.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { QUEUED_NOTE } from '../src/main/providers/openai/responses'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('fix172-queued-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Call = { name: string; args: unknown[] }
type Stub = {
  stub: { calls: Call[]; takeOffNotice: (sid: string, id: string, text: string) => void }
}
const calls = (page: Page, name: string): Promise<Call[]> =>
  page.evaluate((n) => (globalThis as unknown as Stub).stub.calls.filter((c) => c.name === n), name)

describe('a reply queued at OpenAI', () => {
  it('shows the note with Stop there; the note goes when it no longer applies; Stop still stops', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { queuedReply: QUEUED_NOTE })
    try {
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      const reply = page.locator('[data-message-id="m-a5"]')
      const note = reply.locator('[data-notice]', { hasText: 'Still queued at OpenAI' })
      await expect.poll(() => note.textContent()).toContain(QUEUED_NOTE)
      const stop = page.getByRole('button', { name: 'Stop', exact: true })
      await expect.poll(() => stop.isEnabled()).toBe(true)
      // OpenAI started on it: the app takes the note off; the reply still works.
      await page.evaluate(
        (t) => (globalThis as unknown as Stub).stub.takeOffNotice('s-3', 'm-a5', t),
        QUEUED_NOTE
      )
      await expect.poll(() => note.count()).toBe(0)
      await expect.poll(() => reply.getAttribute('data-status')).toBe('streaming')
      await stop.click()
      await expect.poll(() => calls(page, 'stop')).toEqual([{ name: 'stop', args: ['s-3'] }])
      await expect.poll(() => reply.getAttribute('data-status')).toBe('stopped')
    } finally {
      await closePage(page)
    }
  })
})
