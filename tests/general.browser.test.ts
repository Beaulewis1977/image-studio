// Browser test (Phase 11): General mode in the composer hides the Create
// model and image options; files attached to discuss show as chips, go with
// the message, and show under it; Direct mode has no file button. Over the
// in-memory stub (no provider at all).

import type { Page } from 'playwright-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('general-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Call = { name: string; args: unknown[] }
const calls = (page: Page, name: string): Promise<Call[]> =>
  page.evaluate(
    (n) =>
      (globalThis as unknown as { stub: { calls: Call[] } }).stub.calls.filter((c) => c.name === n),
    name
  )
const nextAttach = (page: Page, names: string[]): Promise<void> =>
  page.evaluate((list) => {
    ;(globalThis as unknown as { stub: { nextAttach: string[] } }).stub.nextAttach = list
  }, names)

describe('General mode', () => {
  it('hides the Create model; files go as chips with the message', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const create = page.getByRole('button', { name: 'Create model' })
      await expect.poll(() => create.count()).toBe(1)
      await page.getByRole('radio', { name: 'General' }).click()
      await expect.poll(() => create.count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Options' }).count()).toBe(0)
      await expect
        .poll(() => page.locator('[data-estimate]').getAttribute('title'))
        .toMatch(/^General/)
      await nextAttach(page, ['notes.txt', 'Report.pdf'])
      await page.locator('[data-attach-file]').click()
      const chips = page.locator('[data-file-tray] [data-file-chip]')
      await expect.poll(() => chips.count()).toBe(2)
      expect(await chips.nth(1).textContent()).toMatch(/Report\.pdf.*PDF, 3 pages/)
      expect((await calls(page, 'attachFiles')).at(-1)?.args).toEqual(['files'])
      // One removed before sending.
      await page.getByRole('button', { name: 'Remove notes.txt' }).click()
      await expect.poll(() => chips.count()).toBe(1)
      await page.getByRole('textbox', { name: 'Message' }).fill('What does it say?')
      await page.keyboard.press('Control+Enter')
      await expect
        .poll(() => page.locator('[data-message="user"] [data-file-chip]').count())
        .toBe(1)
      const sent = (await calls(page, 'send')).at(-1)!.args[2] as { mode: string; files: string[] }
      expect(sent.mode).toBe('general')
      expect(sent.files).toHaveLength(1)
      // The tray is empty again.
      expect(await page.locator('[data-file-tray]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('at most 10 files a message, from the picker too', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await nextAttach(
        page,
        Array.from({ length: 11 }, (_, i) => `f${i}.txt`)
      )
      await page.locator('[data-attach-file]').click()
      await expect.poll(() => page.getByText('At most 10 files per message.').count()).toBe(1)
      expect(await page.locator('[data-file-tray] [data-file-chip]').count()).toBe(10)
    } finally {
      await closePage(page)
    }
  })

  it('Direct mode has no file button', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await expect.poll(() => page.locator('[data-attach-file]').count()).toBe(1)
      await page.getByRole('radio', { name: 'Direct' }).click()
      await expect.poll(() => page.locator('[data-attach-file]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })
})
