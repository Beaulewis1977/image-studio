// Browser test (1.10.2): an OK names the card it was given on. The OK on a
// waiting message's card and "Retry anyway" on a Retry card send the id of
// the card showing (the tool card's is in tool-card.browser.test.ts). And a
// newly shown card's OK ignores presses (a click or a key) for 700 ms, so the
// second click of a double-click can't approve the card that replaced the
// one clicked (Codex round 1 of PR #50, finding 3): timed with the page's
// clock held, never a real wait.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import type { Message } from '../src/shared/chat'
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
type Put = { stub: { putMessage: (sid: string, m: Message) => void } }

const calls = (page: Page, name: string) =>
  page.evaluate(
    (n) => (globalThis as unknown as Calls).stub.calls.filter((c) => c.name === n),
    name
  )

describe('an OK names its card', () => {
  it('the OK on a waiting message and “Retry anyway” send the card showing', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.clock.install()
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
      // Past the cards' guard (they appeared just now).
      await page.clock.runFor(700)
      await needsOk.getByRole('button').click()
      await expect
        .poll(() => calls(page, 'confirm'))
        .toEqual([{ name: 'confirm', args: ['s-4', 'u-w', null, true, 'card-queue'] }])
      const retry = page.locator('[data-retry-confirm]')
      await expect.poll(() => retry.count()).toBe(1)
      await retry.getByRole('button', { name: 'Retry anyway' }).click()
      await expect
        .poll(() => calls(page, 'confirmRetry'))
        .toEqual([{ name: 'confirmRetry', args: ['s-4', 'a-r', true, 'card-retry'] }])
    } finally {
      await closePage(page)
    }
  })

  it('a newly shown card’s OK ignores presses (click or key) for 700 ms after it appears', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.clock.install()
      const waiting = (card: string, message: string): Message =>
        ({
          id: 'u-w',
          sessionId: 's-4',
          role: 'user',
          createdAt: 1,
          updatedAt: 1,
          status: 'waiting',
          text: 'a blue kite',
          queueOrder: 1,
          confirm: { reason: 'over-limit', estimateUsd: 0.6, limitUsd: 0.5, message, card }
        }) as Message
      const first = waiting('card-a', 'About $0.60, over your $0.50 per-request limit.')
      await page.evaluate((m) => {
        ;(globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub.chats[
          's-4'
        ] = [m]
      }, first)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const needsOk = page.locator('[data-needs-ok]')
      await expect.poll(() => needsOk.textContent()).toMatch(/\$0\.60/)
      // Time stands still from here; the card is replaced (as when it's asked again).
      const now = await page.evaluate(() => Date.now())
      await page.clock.pauseAt(new Date(now + 1_000))
      await page.evaluate(
        (m) => (globalThis as unknown as Put).stub.putMessage('s-4', m),
        waiting('card-b', 'About $0.90, over your $0.50 per-request limit.')
      )
      await expect.poll(() => needsOk.textContent()).toMatch(/\$0\.90/)
      const ok = needsOk.getByRole('button')
      // A click and a key at once (the second click of a double-click): ignored.
      await ok.click()
      await ok.focus()
      await page.keyboard.press('Enter')
      await page.keyboard.press(' ')
      expect(await calls(page, 'confirm')).toEqual([])
      // Still ignored just before 700 ms.
      await page.clock.runFor(699)
      await ok.click()
      expect(await calls(page, 'confirm')).toEqual([])
      // At 700 ms it counts, for the card showing.
      await page.clock.runFor(1)
      await ok.click()
      await expect
        .poll(() => calls(page, 'confirm'))
        .toEqual([{ name: 'confirm', args: ['s-4', 'u-w', null, true, 'card-b'] }])
    } finally {
      await closePage(page)
    }
  })

  it('a tool card’s and a Retry card’s OK ignore presses for 700 ms after a new card appears', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.clock.install()
      const reply = (card: string, message: string): Message =>
        ({
          id: 'a-t',
          sessionId: 's-4',
          role: 'assistant',
          createdAt: 2,
          updatedAt: 2,
          status: 'streaming',
          text: 'One moment.',
          replyTo: 'u-t',
          items: [
            {
              type: 'tool',
              key: 'call-cost',
              at: 0,
              name: 'create_image',
              label: 'Create image',
              prompt: 'A teapot',
              status: 'waiting',
              confirm: { reason: 'over-limit', estimateUsd: 0.6, limitUsd: 0.5, message, card }
            }
          ]
        }) as Message
      const failed = (card: string, message: string): Message =>
        ({
          id: 'a-r',
          sessionId: 's-4',
          role: 'assistant',
          createdAt: 4,
          updatedAt: 4,
          status: 'failed',
          text: '',
          replyTo: 'u-r',
          confirm: { reason: 'may-charge-again', estimateUsd: 0.05, message, card }
        }) as Message
      const user = (id: string, createdAt: number): Message =>
        ({
          id,
          sessionId: 's-4',
          role: 'user',
          createdAt,
          updatedAt: createdAt,
          status: 'done',
          text: 'a red fox'
        }) as Message
      await page.evaluate(
        (ms) => {
          ;(globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub.chats[
            's-4'
          ] = ms
        },
        [
          user('u-t', 1),
          reply('card-t1', 'About $0.60, over your limit.'),
          user('u-r', 3),
          failed('card-r1', 'The first try may already have been charged.')
        ]
      )
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const tool = page.locator('[data-tool-confirm]')
      const retry = page.locator('[data-retry-confirm]')
      await expect.poll(() => tool.count()).toBe(1)
      await expect.poll(() => retry.count()).toBe(1)
      // Time stands still from here; both cards are shown again (new cards).
      const now = await page.evaluate(() => Date.now())
      await page.clock.pauseAt(new Date(now + 1_000))
      await page.evaluate(
        (ms) => ms.forEach((m) => (globalThis as unknown as Put).stub.putMessage('s-4', m)),
        [
          reply('card-t2', 'About $0.90, over your limit.'),
          failed('card-r2', 'The first try may have been charged. Asked again.')
        ]
      )
      await expect.poll(() => tool.textContent()).toMatch(/\$0\.90/)
      await expect.poll(() => retry.textContent()).toMatch(/Asked again/)
      const toolOk = tool.getByRole('button', { name: 'Send' })
      const retryOk = retry.getByRole('button', { name: 'Retry anyway' })
      await toolOk.click()
      await retryOk.click()
      await retryOk.focus()
      await page.keyboard.press('Enter')
      expect(await calls(page, 'confirm')).toEqual([])
      expect(await calls(page, 'confirmRetry')).toEqual([])
      await page.clock.runFor(700)
      await toolOk.click()
      await retryOk.click()
      await expect
        .poll(() => calls(page, 'confirm'))
        .toEqual([{ name: 'confirm', args: ['s-4', 'a-t', 'call-cost', true, 'card-t2'] }])
      await expect
        .poll(() => calls(page, 'confirmRetry'))
        .toEqual([{ name: 'confirmRetry', args: ['s-4', 'a-r', true, 'card-r2'] }])
    } finally {
      await closePage(page)
    }
  })
})
