// Browser test: the Billing page and its settings (Phase 5), with made-up
// numbers from the stub (tests/browser/stub-billing.ts): the credit
// (remaining, burn rate, lasts until renewal?), Match my balance, a budget
// at 92% (the sidebar's amber dot), this month by day, the top projects and
// chats, and Settings → Billing & budget saving the credit. Stub API only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import {
  closePage,
  openApp,
  settingsArrived,
  startApp,
  stopApp,
  type Harness
} from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('billing-browser')
})
afterAll(async () => {
  await stopApp(h)
})

const calls = async (page: Page, name: string): Promise<unknown[][]> =>
  (
    await page.evaluate(
      () =>
        (globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } }).stub
          .calls
    )
  )
    .filter((c) => c.name === name)
    .map((c) => c.args)

const side = (page: Page) => page.locator('[data-main-sidebar]')

describe('the Billing page', () => {
  it('the credit, the budget, the month; the sidebar flags the budget past 90%', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await expect
        .poll(() => side(page).locator('[data-billing-alert]').getAttribute('title'))
        .toBe('OpenAI budget past 90%')
      await side(page)
        .getByRole('button', { name: /^Billing/ })
        .click()
      const main = page.getByRole('main', { name: 'Billing' })
      await main.locator('[data-credit="openai"]').waitFor()
      expect(await main.locator('[data-credit-remaining]').textContent()).toBe('$34.91')
      expect(await main.locator('[data-credit="openai"]').textContent()).toContain(
        'from the balance you entered'
      )
      expect(await main.locator('[data-credit-lasts]').getAttribute('data-credit-lasts')).toBe(
        'yes'
      )
      expect(await main.locator('[data-credit-source]').textContent()).toMatch(
        /Image Studio’s own record/
      )
      const budget = main.locator('[data-budget="openai"]')
      expect(await budget.textContent()).toMatch(/\$9\.20 of \$10\.00.*|hard stop/)
      expect(await main.locator('[data-days] > div').count()).toBe(20)
      expect(await main.locator('[data-month-totals]').textContent()).toContain(
        'not split (before 0.5.0)'
      )
      // 1.9.0: requests with no price set, shown only.
      expect(await main.locator('[data-unpriced="openai"]').textContent()).toBe(
        'OpenAI: 2 requests with no price set (not counted)'
      )
      // Batch spend per job (1.8.1): every job, in the Trash or removed too, never as a chat.
      const jobs = main.locator('[data-batch-jobs] > li')
      expect(await jobs.allTextContents()).toEqual([
        expect.stringMatching(/^Recipe test A\$0\.03$/),
        expect.stringMatching(/^RC18 W \(in the Trash\)\$0\.0\d+$/),
        expect.stringMatching(/^RC18 C \(removed\)\$0\.0\d+$/)
      ])
      expect(await main.locator('[data-top-chats]').textContent()).not.toContain('Batch')
      await main.locator('[data-top-projects]').getByRole('button', { name: 'Brand kit' }).click()
      await page.getByRole('main', { name: 'Project' }).waitFor()
    } finally {
      await closePage(page)
    }
  })

  it('Match my balance saves what you enter', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page)
        .getByRole('button', { name: /^Billing/ })
        .click()
      await page.getByRole('button', { name: 'Match my balance…' }).click()
      const dialog = page.locator('[data-match-balance]')
      await dialog.getByLabel('Balance now').fill('$31.50')
      await dialog.getByRole('button', { name: 'Save' }).click()
      await expect.poll(() => calls(page, 'matchBalance')).toEqual([[31.5]])
    } finally {
      await closePage(page)
    }
  })

  it('Settings → Billing & budget: turning the credit on and a budget’s hard stop', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      const credit = page.locator('[data-credit-settings]')
      await credit.waitFor()
      await credit.getByRole('switch', { name: 'Track the monthly API credit' }).click()
      const last = async (): Promise<Record<string, unknown>> =>
        ((await calls(page, 'updateSettings')).at(-1)?.[0] ?? {}) as Record<string, unknown>
      await expect
        .poll(async () => {
          const s = (await last()).spending as {
            providers?: { openai?: { credit?: { enabled?: boolean } } }
          }
          return s?.providers?.openai?.credit?.enabled
        })
        .toBe(true)
      const budgets = page.locator('[data-budget-settings]')
      await budgets.getByRole('switch', { name: 'OpenAI budget' }).click()
      await expect
        .poll(async () => {
          const s = (await last()).spending as {
            providers?: { openai?: { budget?: { enabled?: boolean } } }
          }
          return s?.providers?.openai?.budget?.enabled
        })
        .toBe(true)
    } finally {
      await closePage(page)
    }
  })
})

describe('Billing → Still being checked', () => {
  it('lists replies still checked; only one over 7 days old can be marked resolved, after you confirm', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page)
        .getByRole('button', { name: /^Billing/ })
        .click()
      const main = page.getByRole('main', { name: 'Billing' })
      const list = main.locator('[data-pending-checks]')
      await list.waitFor()
      expect(await list.locator('li').count()).toBe(2)
      const recent = main.locator('[data-pending-check="job-new"]')
      expect(await recent.getByRole('button', { name: 'Mark as resolved' }).count()).toBe(0)
      expect(await recent.locator('[data-pending-wait]').textContent()).toMatch(/after 7 days/)
      const old = main.locator('[data-pending-check="job-old"]')
      expect(await old.textContent()).toMatch(/Stop not confirmed/)
      // Asks first: Cancel changes nothing.
      await old.getByRole('button', { name: 'Mark as resolved' }).click()
      const dialog = page.getByRole('alertdialog')
      await dialog.waitFor()
      expect(await dialog.textContent()).toMatch(/stops checking this reply.*record is kept/s)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      await dialog.waitFor({ state: 'hidden' })
      expect(await calls(page, 'resolvePendingCheck')).toEqual([])
      // Confirmed: resolved, and gone from the list.
      await old.getByRole('button', { name: 'Mark as resolved' }).click()
      await page.getByRole('alertdialog').locator('[data-confirm]').click()
      await expect.poll(() => calls(page, 'resolvePendingCheck')).toEqual([['job-old']])
      await expect.poll(() => list.locator('li').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })
})
