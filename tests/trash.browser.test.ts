// Browser test: the Trash screen — restore, and deleting for good only after
// a confirmation that says what goes (with the one-time token).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined

beforeAll(async () => {
  h = await startApp('trash-browser')
})
afterAll(async () => {
  await stopApp(h)
})

const calls = (page: Page) =>
  page.evaluate(
    () =>
      (globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } }).stub.calls
  )

async function openTrash(page: Page): Promise<void> {
  await page
    .locator('[data-main-sidebar]')
    .getByRole('button', { name: /^Trash/ })
    .click()
  await page.locator('[data-trash-list]').waitFor()
}

describe('Trash', () => {
  it('restores an item', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openTrash(page)
      await page.locator('[data-restore="t-2"]').click()
      await expect.poll(() => page.locator('[data-trash-item="t-2"]').count()).toBe(0)
      expect((await calls(page)).find((c) => c.name === 'restoreFromTrash')?.args).toEqual([
        ['t-2']
      ])
    } finally {
      await closePage(page)
    }
  })

  it('deleting for good asks first; Cancel deletes nothing', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openTrash(page)
      await page.locator('[data-delete-forever="t-1"]').click()
      const dialog = page.getByRole('alertdialog')
      await expect
        .poll(() => dialog.locator('[data-delete-preview]').textContent())
        .toMatch(/1 item.*1 file \(4\.0 KB\)/)
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      expect((await calls(page)).some((c) => c.name === 'deleteForever')).toBe(false)
      expect(await page.locator('[data-trash-item="t-1"]').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('Empty Trash removes everything after confirming, with the token from the preview', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openTrash(page)
      await page.locator('[data-empty-trash]').click()
      const dialog = page.getByRole('alertdialog')
      await dialog.getByRole('button', { name: 'Delete 2 items' }).click()
      await expect
        .poll(() => page.locator('[data-empty-state]').textContent())
        .toMatch(/The Trash is empty/)
      const log = await calls(page)
      const prep = log.findIndex((c) => c.name === 'prepareDelete')
      const del = log.findIndex((c) => c.name === 'deleteForever')
      expect(prep).toBeGreaterThanOrEqual(0)
      expect(del).toBeGreaterThan(prep)
      expect(log[prep].args).toEqual(['all'])
    } finally {
      await closePage(page)
    }
  })

  it('a permanent delete that fails says which items stayed in the Trash', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { deleteFails: true })
    try {
      await openTrash(page)
      await page.locator('[data-delete-forever="t-1"]').click()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete 1 item' }).click()
      const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'couldn’t be deleted' })
      await expect.poll(() => toast.textContent()).toMatch(/1 item couldn’t be deleted/)
      expect(await toast.textContent()).toContain('Moonlit harbor')
      expect(await toast.textContent()).toContain('stays in the Trash')
      expect(await page.locator('[data-trash-item="t-1"]').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })
})
