// Browser test (1.8.3) over the in-memory stub: a send that comes back late
// clears only what it sent. While the send is on its way (held in the stub
// until the test lets it through), the next message is typed and another
// image attached; once the send comes back they're still there. Before 1.8.3
// the composer cleared everything when the send returned (the phone's queue
// test met it on a slow runner). No clock: each step waits for its own change.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('composer-late-send-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Call = { name: string; args: unknown[] }
type Stub = { stub: { calls: Call[]; nextAttach: string[]; sendHold: (() => void)[] | null } }
const sends = (page: Page): Promise<Call[]> =>
  page.evaluate(() => (globalThis as unknown as Stub).stub.calls.filter((c) => c.name === 'send'))
const nextAttach = (page: Page, names: string[]): Promise<void> =>
  page.evaluate((list) => {
    ;(globalThis as unknown as Stub).stub.nextAttach = list
  }, names)
const holdSends = (page: Page): Promise<void> =>
  page.evaluate(() => {
    ;(globalThis as unknown as Stub).stub.sendHold = []
  })
/** Lets the held sends through (and holds nothing more): how many there were. */
const releaseSends = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const s = (globalThis as unknown as Stub).stub
    const held = s.sendHold ?? []
    s.sendHold = null
    for (const r of held) r()
    return held.length
  })

describe('composer: a send that comes back late', () => {
  it('clears only what it sent: the next message and a new image stay', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const box = page.getByRole('textbox', { name: 'Message' })
      const tray = page.locator('[data-tray-item]')
      await nextAttach(page, ['ref.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await tray.first().waitFor({ timeout: 0 })
      const sentImage = (await tray.first().getAttribute('data-tray-item'))!

      // Send, and hold its answer: the send is logged, then waits in the stub.
      await box.fill('first message')
      await holdSends(page)
      await page.keyboard.press('Control+Enter')
      await page.waitForFunction(
        () => (globalThis as unknown as Stub).stub.calls.some((c) => c.name === 'send'),
        undefined,
        { timeout: 0 }
      )

      // Meanwhile: the next message, and another image.
      await box.fill('second message')
      await nextAttach(page, ['b.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      const added = page.locator(`[data-tray-item]:not([data-tray-item="${sentImage}"])`)
      await added.waitFor({ timeout: 0 })
      const newImage = (await added.getAttribute('data-tray-item'))!

      // The send comes back: the image it took leaves the tray (its own change).
      expect(await releaseSends(page)).toBe(1)
      await page
        .locator(`[data-tray-item="${sentImage}"]`)
        .waitFor({ state: 'detached', timeout: 0 })

      // What was typed and attached meanwhile is still there.
      expect(await box.inputValue()).toBe('second message')
      expect(
        await tray.evaluateAll((els) => els.map((e) => e.getAttribute('data-tray-item')))
      ).toEqual([newImage])
      // And the message that went was the first one, with its own image only.
      const all = await sends(page)
      expect(all).toHaveLength(1)
      expect(all[0].args[1]).toBe('first message')
      const draft = all[0].args[2] as { attachments?: { assetId: string }[] }
      expect(draft.attachments?.map((a) => a.assetId)).toEqual([sentImage])
    } finally {
      await closePage(page)
    }
  })
})
