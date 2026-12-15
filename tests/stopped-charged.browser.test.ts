// A stopped reply says it may have been charged (1.9.2, item 6; promised in
// 1.7.1), as interrupted and failed replies do. The renderer with the stub API;
// the phone's view is the same component (phone-app.browser.test.ts checks it
// on a reply stopped through the app).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('stopped-charged-browser')
})
afterAll(async () => {
  await stopApp(h)
})

describe('a stopped reply', () => {
  it('says “It may have been charged.” when it may have been; not when it wasn’t', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const now = Date.now()
        const stub = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
        const pair = (n: number, charged: 'maybe' | 'no') => [
          {
            id: `u-${n}`,
            sessionId: 's-4',
            role: 'user',
            createdAt: now - 10 + n * 2,
            updatedAt: now - 10 + n * 2,
            status: 'done',
            text: `message ${n}`
          },
          {
            id: `a-${n}`,
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now - 9 + n * 2,
            updatedAt: now - 9 + n * 2,
            status: 'stopped',
            text: 'A partial',
            replyTo: `u-${n}`,
            charged
          }
        ]
        stub.chats['s-4'] = [...pair(1, 'maybe'), ...pair(2, 'no')]
      })
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const stopped = page.locator('[data-message="assistant"] [data-status="stopped"]')
      await expect.poll(() => stopped.count()).toBe(2)
      expect(await stopped.nth(0).textContent()).toMatch(/Stopped\. It may have been charged\./)
      expect(await stopped.nth(1).textContent()).not.toMatch(/may have been charged/)
    } finally {
      await closePage(page)
    }
  })
})
