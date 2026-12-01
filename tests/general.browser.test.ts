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
      expect(await chips.nth(1).textContent()).toMatch(/Report\.pdf.*PDF, 2 KB/)
      expect((await calls(page, 'attachFiles')).at(-1)?.args).toEqual(['files', 10])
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

  it('the picker is told how many files the message has room for (of its 10)', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await nextAttach(page, ['a.txt', 'b.txt'])
      await page.locator('[data-attach-file]').click()
      await expect.poll(() => page.locator('[data-file-tray] [data-file-chip]').count()).toBe(2)
      await page.locator('[data-attach-file]').click()
      await expect.poll(async () => (await calls(page, 'attachFiles')).length).toBe(2)
      expect((await calls(page, 'attachFiles')).map((c) => c.args)).toEqual([
        ['files', 10],
        ['files', 8]
      ])
    } finally {
      await closePage(page)
    }
  })

  it('Attach images has no 10-file ceiling (the model’s own image limit applies)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await nextAttach(page, ['a.png', 'b.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(() => page.locator('[data-tray-item]').count()).toBe(2)
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(async () => (await calls(page, 'attachFiles')).length).toBe(2)
      for (const c of await calls(page, 'attachFiles')) {
        expect(c.args[0]).toBe('images')
        expect(c.args[1] ?? null).toBeNull()
      }
    } finally {
      await closePage(page)
    }
  })

  it('both attach buttons wait while a pick is under way', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    type Hold = { stub: { attachHold: (() => void)[] | null } }
    try {
      await page.evaluate(() => {
        ;(globalThis as unknown as Hold).stub.attachHold = []
      })
      const images = page.getByRole('button', { name: 'Attach images' })
      const file = page.locator('[data-attach-file]')
      await file.click()
      await expect.poll(() => file.isDisabled()).toBe(true)
      expect(await images.isDisabled()).toBe(true)
      await page.evaluate(() => {
        const s = (globalThis as unknown as Hold).stub
        for (const r of s.attachHold ?? []) r()
        s.attachHold = null
      })
      await expect.poll(() => file.isDisabled()).toBe(false)
      expect(await images.isDisabled()).toBe(false)
      expect(await calls(page, 'attachFiles')).toHaveLength(1)
    } finally {
      await closePage(page)
    }
  })

  it('a dropped document is refused: “Use Attach a file for documents.”', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-composer]').evaluate((el) => {
        // The page's own DataTransfer and DragEvent (this file has no DOM types).
        const w = globalThis as unknown as {
          DataTransfer: new () => { items: { add(f: unknown): void } }
          DragEvent: new (type: string, o: Record<string, unknown>) => Event
        }
        const dt = new w.DataTransfer()
        dt.items.add(new File(['%PDF-1.7'], 'report.pdf', { type: 'application/pdf' }))
        el.dispatchEvent(
          new w.DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true })
        )
      })
      await expect.poll(() => page.getByText('Use Attach a file for documents.').count()).toBe(1)
      expect(await calls(page, 'attachBytes')).toEqual([])
      expect(await page.locator('[data-file-chip]').count()).toBe(0)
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
