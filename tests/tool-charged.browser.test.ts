// A tool call that failed and may have been charged says so on its card
// (1.9.2, item 3), instead of only its estimate. The renderer with the stub API.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('tool-charged-browser')
})
afterAll(async () => {
  await stopApp(h)
})

describe('a tool card that may have been charged', () => {
  it('says “May have been charged” with its estimate', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const now = Date.now()
        const stub = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
        stub.chats['s-4'] = [
          {
            id: 'u-x',
            sessionId: 's-4',
            role: 'user',
            createdAt: now - 2,
            updatedAt: now - 2,
            status: 'done',
            text: 'make an image of a red bicycle'
          },
          {
            id: 'a-x',
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now - 1,
            updatedAt: now - 1,
            status: 'done',
            text: '',
            replyTo: 'u-x',
            notices: [
              'A request in this reply failed and may have been charged, so this reply stopped here: nothing was asked for again. Send a new message to try again.'
            ],
            items: [
              {
                type: 'tool',
                key: 'call-1',
                at: 0,
                name: 'create_image',
                status: 'failed',
                charged: 'maybe',
                estimate: { lines: [], usd: 0.0472, unknown: false },
                error: {
                  kind: 'network',
                  title: 'Can’t reach Google',
                  message: 'The connection dropped.'
                }
              }
            ]
          }
        ]
      })
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const card = page.locator('[data-tool-card="failed"]')
      await expect.poll(() => card.textContent()).toMatch(/May have been charged \(≈ \$0\.05\)/)
      expect(await card.textContent()).not.toMatch(/Not charged/)
    } finally {
      await closePage(page)
    }
  })
})
