// Browser test (1.10.2): an OK names the card it was given on. The OK on a
// waiting message's card and "Retry anyway" on a Retry card send the id of
// the card showing (the tool card's is in tool-card.browser.test.ts).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('ok-card-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Calls = { stub: { calls: { name: string; args: unknown[] }[] } }

describe('an OK names its card', () => {
  it('the OK on a waiting message and “Retry anyway” send the card showing', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const now = Date.now()
        const stub = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
        stub.chats['s-4'] = [
          {
            id: 'u-r',
            sessionId: 's-4',
            role: 'user',
            createdAt: now - 4,
            updatedAt: now - 4,
            status: 'done',
            text: 'a red fox'
          },
          {
            id: 'a-r',
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now - 3,
            updatedAt: now - 3,
            status: 'failed',
            text: '',
            replyTo: 'u-r',
            confirm: {
              reason: 'may-charge-again',
              estimateUsd: 0.05,
              message: 'The first try may already have been charged.',
              card: 'card-retry'
            }
          },
          {
            id: 'u-w',
            sessionId: 's-4',
            role: 'user',
            createdAt: now - 2,
            updatedAt: now - 2,
            status: 'waiting',
            text: 'a blue kite',
            queueOrder: 1,
            confirm: {
              reason: 'over-limit',
              estimateUsd: 0.6,
              limitUsd: 0.5,
              message: 'About $0.60, over your $0.50 per-request limit.',
              card: 'card-queue'
            }
          }
        ]
      })
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const needsOk = page.locator('[data-needs-ok]')
      await expect.poll(() => needsOk.count()).toBe(1)
      await needsOk.getByRole('button').click()
      const calls = (name: string) =>
        page.evaluate(
          (n) => (globalThis as unknown as Calls).stub.calls.filter((c) => c.name === n),
          name
        )
      await expect
        .poll(() => calls('confirm'))
        .toEqual([{ name: 'confirm', args: ['s-4', 'u-w', null, true, 'card-queue'] }])
      const retry = page.locator('[data-retry-confirm]')
      await expect.poll(() => retry.count()).toBe(1)
      await retry.getByRole('button', { name: 'Retry anyway' }).click()
      await expect
        .poll(() => calls('confirmRetry'))
        .toEqual([{ name: 'confirmRetry', args: ['s-4', 'a-r', true, 'card-retry'] }])
    } finally {
      await closePage(page)
    }
  })
})
