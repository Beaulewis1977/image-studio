// Browser test (1.13.0): Settings → Providers & accounts → Anthropic (add a
// key; the page then says it talks to api.anthropic.com) and Settings →
// Billing & budget → the Anthropic credit ($100, no carrying over) and its
// budget. Stub API only: no real key, no network. Each step waits for what
// the page shows (no timers), so it's race-free.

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
  h = await startApp('anthropic-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Credit = Record<string, unknown>
const savedCredit = async (page: Page): Promise<Credit | undefined> => {
  const patches = await page.evaluate(() =>
    (globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } }).stub.calls
      .filter((c) => c.name === 'updateSettings')
      .map((c) => c.args[0])
  )
  const last = patches.at(-1) as
    { spending?: { providers?: Record<string, { credit?: Credit }> } } | undefined
  return last?.spending?.providers?.anthropic?.credit
}
const openSettings = async (page: Page): Promise<void> => {
  await page.locator('[data-main-sidebar]').getByRole('button', { name: 'Settings' }).click()
  await settingsArrived(page)
}

describe('Anthropic in Settings', () => {
  it('a key: added, and the page says where the app talks to', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      const list = page.locator('[data-key-list="anthropic"]')
      await list.waitFor()
      expect(await page.getByText('api.anthropic.com/v1').count()).toBe(0)
      await list.getByLabel('Name for the new Anthropic key').fill('Image Studio')
      await list
        .getByLabel('New Anthropic key', { exact: true })
        .fill('sk-ant-api03-FAKE-0000000000001')
      await list.getByRole('button', { name: /^(Save key|Add key)$/ }).click()
      await list.locator('[data-key-row="Image Studio"]').waitFor()
      await page.getByText(/now: api\.openai\.com, api\.anthropic\.com\/v1/).waitFor()
    } finally {
      await closePage(page)
    }
  })

  it('the credit starts at $100 a month and never carries over; it has a budget', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      const credit = page.locator('[data-provider-credit="anthropic"]')
      await credit.waitFor()
      await credit.getByRole('switch', { name: 'Track the Anthropic credit' }).click()
      await expect.poll(async () => (await savedCredit(page))?.enabled).toBe(true)
      expect(await savedCredit(page)).toMatchObject({
        monthlyUsd: 100,
        rollsOver: false,
        paidFallback: false
      })
      expect(await credit.getByRole('switch', { name: /carries over/ }).count()).toBe(0)
      await page
        .locator('[data-budget-settings]')
        .getByRole('switch', { name: 'Anthropic budget' })
        .waitFor()
    } finally {
      await closePage(page)
    }
  })
})
