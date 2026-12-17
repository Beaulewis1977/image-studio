// Browser test (Step 0): tool cards are generic. A tool's card takes its saved
// label (the generic icon when it has none of its own); an approval card reads
// "Allow" / "Skip", a cost card keeps "Send" / "Skip"; an older saved image
// tool card (no label) reads as before. An OK names its card (1.10.2).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('tool-card-browser')
})
afterAll(async () => {
  await stopApp(h)
})

describe('tool cards', () => {
  it('a generic card waits for Allow; a cost card says Send; an old image card reads as before', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const now = Date.now()
        const stub = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
        stub.chats['s-4'] = [
          {
            id: 'u-t',
            sessionId: 's-4',
            role: 'user',
            createdAt: now - 3,
            updatedAt: now - 3,
            status: 'done',
            text: 'write a note'
          },
          {
            id: 'a-old',
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now - 2,
            updatedAt: now - 2,
            status: 'done',
            text: 'Here it is.',
            replyTo: 'u-t',
            items: [{ type: 'tool', key: 'call-old', at: 0, name: 'create_image', status: 'done' }]
          },
          {
            id: 'a-t',
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now - 1,
            updatedAt: now - 1,
            status: 'streaming',
            text: 'One moment.',
            replyTo: 'u-t',
            items: [
              {
                type: 'tool',
                key: 'call-ok',
                at: 0,
                name: 'fake_note',
                label: 'Fake note',
                summary: 'Note: about tea',
                status: 'waiting',
                confirm: {
                  reason: 'approval',
                  estimateUsd: 0,
                  message: 'Fake note waits for your OK: Note: about tea.',
                  card: 'card-ok'
                }
              },
              {
                type: 'tool',
                key: 'call-cost',
                at: 0,
                name: 'create_image',
                label: 'Create image',
                icon: 'image-plus',
                prompt: 'A teapot',
                status: 'waiting',
                confirm: {
                  reason: 'over-limit',
                  estimateUsd: 0.6,
                  limitUsd: 0.5,
                  message: 'About $0.60, over your $0.50 per-request limit.'
                }
              }
            ]
          }
        ]
      })
      // The page's clock, so the card's OK can be pressed once its guard is over (1.10.2).
      await page.clock.install()
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const waiting = page.locator('[data-tool-card="waiting"]')
      await expect.poll(() => waiting.count()).toBe(2)
      const generic = waiting.filter({ hasText: 'Fake note' })
      expect(await generic.textContent()).toMatch(/Waiting for your OK/)
      expect(await generic.textContent()).toMatch(/Note: about tea/)
      expect(await generic.locator('[data-tool-confirm="approval"]').count()).toBe(1)
      expect(await generic.getByRole('button', { name: 'Allow' }).count()).toBe(1)
      expect(await generic.getByRole('button', { name: 'Skip' }).count()).toBe(1)
      const cost = waiting.filter({ hasText: 'A teapot' })
      expect(await cost.getByRole('button', { name: 'Send' }).count()).toBe(1)
      expect(await cost.getByRole('button', { name: 'Allow' }).count()).toBe(0)
      // An older saved card (no label) reads as it did.
      expect(await page.locator('[data-tool-card="done"]').textContent()).toMatch(/Create image/)
      await page.clock.runFor(700)
      await generic.getByRole('button', { name: 'Allow' }).click()
      await expect
        .poll(() =>
          page.evaluate(() =>
            (
              globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } }
            ).stub.calls.filter((c) => c.name === 'confirm')
          )
        )
        // 1.10.2: the OK names the card it was given on.
        .toEqual([{ name: 'confirm', args: ['s-4', 'a-t', 'call-ok', true, 'card-ok'] }])
    } finally {
      await closePage(page)
    }
  })
})
