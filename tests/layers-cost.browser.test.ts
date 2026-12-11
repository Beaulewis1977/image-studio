// Browser test (1.8.3) over the in-memory stub: a reply with several images
// (a Google "split into layers") saves them one by one and writes their costs
// only once it has every one. A card shown while the reply is still under way
// reads its image again when the reply finishes, so "What was sent" shows the
// cost, not "—". Race-free: the stub's reply stays under way until the test
// ends it (stub.finishLayers: the costs first, then "done", as the app does).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Locator, Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('layers-cost-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Stub = { stub: { finishLayers?: () => void } }

/** An image card's "What was sent", opened, with its Cost section unfolded. */
async function openSent(page: Page, card: Locator): Promise<Locator> {
  await card.getByRole('button', { name: 'More actions' }).click()
  await page.locator('[data-card-sent]').click()
  const dialog = page.getByRole('dialog', { name: 'What was sent' })
  await dialog.locator('summary', { hasText: /^Cost$/ }).click()
  return dialog
}

/** The panel's Cost line (the image's own cost; "—" when it has none). */
const costLine = (dialog: Locator): Locator =>
  dialog.locator('dt', { hasText: /^Cost$/ }).locator('xpath=following-sibling::dd[1]')

describe('a reply with several images', () => {
  it('its cards show each image’s cost once the reply finishes', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { layersReply: true })
    try {
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      const cards = page.locator('[data-message-id="m-a6"] figure[data-image-card="done"]')
      await expect.poll(() => cards.count()).toBe(2)

      // Under way: both images are saved, their costs aren't written yet.
      const first = await openSent(page, cards.nth(0))
      expect((await costLine(first).innerText()).trim()).toBe('—')

      // The reply finishes (costs written, then done): the open panel shows the cost.
      await page.evaluate(() => (globalThis as unknown as Stub).stub.finishLayers!())
      await expect.poll(async () => (await costLine(first).innerText()).trim()).toBe('$0.04')
      await page.keyboard.press('Escape')
      await first.waitFor({ state: 'hidden' })

      // The other card too.
      const second = await openSent(page, cards.nth(1))
      await expect.poll(async () => (await costLine(second).innerText()).trim()).toBe('$0.04')
    } finally {
      await closePage(page)
    }
  })
})
