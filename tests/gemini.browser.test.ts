// Browser test (Phase 9a): Settings → Providers & accounts → Google Gemini
// (add a named key, add a second, switch, rename, remove after confirming)
// and Settings → Billing & budget → the Google AI Pro credit (starts at $10,
// carries over, Prepay past it). Stub API only: no real key, no network.
// Each step waits for what the page shows (no timers), so it's race-free.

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
  h = await startApp('gemini-browser')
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

describe('Google Gemini in Settings', () => {
  it('keys: add, add another (in use), switch back, rename, remove after confirming', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      const list = page.locator('[data-key-list="google"]')
      await list.waitFor()
      // No key yet: the add form only.
      expect(await list.locator('[data-key-row]').count()).toBe(0)
      const add = async (name: string, key: string): Promise<void> => {
        await list.getByLabel('Name for the new Google key').fill(name)
        await list.getByLabel('New Google key', { exact: true }).fill(key)
        await list.getByRole('button', { name: /^(Save key|Add key)$/ }).click()
        await list.locator(`[data-key-row="${name}"]`).waitFor()
      }
      await add('Personal', 'AIzaSyFAKE-personal-0000000001')
      await add('Second project', 'AIzaSyFAKE-second-00000000002')
      const row = (n: string) => list.locator(`[data-key-row="${n}"]`)
      expect(await row('Second project').getAttribute('data-key-in-use')).toBe('yes')
      expect(await row('Personal').getAttribute('data-key-in-use')).toBe('no')
      // Masked: never the whole key on the page.
      expect(await page.content()).not.toContain('AIzaSyFAKE-personal-0000000001')
      expect(await row('Personal').locator('[data-key-masked]').textContent()).toBe('••••0001')

      await row('Personal').getByRole('button', { name: 'Use this one' }).click()
      await expect.poll(() => row('Personal').getAttribute('data-key-in-use')).toBe('yes')
      expect((await calls(page, 'useKey')).at(-1)?.[0]).toBe('google')

      await row('Second project').getByRole('button', { name: 'Rename' }).click()
      await list.getByLabel('Key name').fill('Work')
      await list.getByRole('button', { name: 'Save', exact: true }).click()
      await row('Work').waitFor()

      // Remove asks first; nothing is removed until you confirm.
      await row('Work').getByRole('button', { name: 'Remove' }).click()
      const dialog = page.getByRole('alertdialog')
      await dialog.waitFor()
      expect(await dialog.textContent()).toMatch(/only removed from this PC/)
      expect(await calls(page, 'deleteKey')).toHaveLength(0)
      await dialog.getByRole('button', { name: 'Remove key' }).click()
      await expect.poll(() => list.locator('[data-key-row]').count()).toBe(1)
      expect((await calls(page, 'deleteKey')).at(-1)?.[0]).toBe('google')
      // OpenAI's keys are untouched.
      expect(await page.locator('[data-key-list="openai"] [data-key-row]').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('the Google credit starts at $10 a month, carries over, Prepay past it', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      const credit = page.locator('[data-provider-credit="google"]')
      await credit.waitFor()
      expect(await credit.getByLabel('Google: Monthly credit').inputValue()).toBe('10')
      await credit.getByRole('switch', { name: 'Track the Google credit' }).click()
      const last = async () =>
        ((await calls(page, 'updateSettings')).at(-1)?.[0] ?? {}) as {
          spending?: {
            providers?: {
              google?: { credit?: Record<string, unknown> }
              openai?: unknown
            }
          }
        }
      await expect
        .poll(async () => (await last()).spending?.providers?.google?.credit?.enabled)
        .toBe(true)
      const saved = (await last()).spending!.providers!.google!.credit!
      expect(saved).toMatchObject({ monthlyUsd: 10, rollsOver: true, paidFallback: true })
      // OpenAI's credit stays as it was.
      expect(
        (await last()).spending?.providers?.openai as { credit?: { enabled?: boolean } }
      ).toMatchObject({ credit: { enabled: false } })
      await credit.getByRole('switch', { name: 'Google: Unused credit carries over' }).waitFor()
      // A Google budget sits beside OpenAI's.
      await page
        .locator('[data-budget-settings]')
        .getByRole('switch', { name: 'Google Gemini budget' })
        .waitFor()
    } finally {
      await closePage(page)
    }
  })
})
