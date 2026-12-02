// Browser test (Phase 14b) over the in-memory stub: the tray's numbers, uses
// and notes, and Direct mode's "Add image notes to prompt" (the block goes
// into your text where you see it; nothing is added at Send).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('prompt-helper-browser')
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

describe('image uses and notes', () => {
  it('numbers the tray, sets a use and a note, and adds the notes block only when asked', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await nextAttach(page, ['photo.png', 'ref.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      const items = page.locator('[data-tray-item]')
      await expect.poll(() => items.count()).toBe(2)
      expect(await items.first().textContent()).toContain('1 · Edit')
      expect(await items.nth(1).textContent()).toContain('2 · Ref')
      await page.getByRole('radio', { name: 'Direct' }).click()
      // Use: Copy an item; a note.
      await items.nth(1).hover()
      await page.getByRole('button', { name: 'Options for ref.png' }).click()
      await page.getByRole('menuitemradio', { name: 'Copy an item' }).click()
      await expect.poll(() => items.nth(1).textContent()).toContain('2 · Item')
      await items.nth(1).hover()
      await page.getByRole('button', { name: 'Options for ref.png' }).click()
      await page.getByRole('menuitem', { name: 'Add a note…' }).click()
      await page.getByLabel('Image 2 note').fill('copy only the hat')
      await page.getByLabel('Image 2 note').press('Enter')
      // Set but not added: the hint says the image model won't see them.
      await page.locator('[data-image-notes-hint]').waitFor()
      const box = page.getByRole('textbox', { name: 'Message' })
      await box.fill('put the hat on the dog')
      await page.locator('[data-add-image-notes]').click()
      const typed =
        'put the hat on the dog\n\nImage 1 is the image to edit.\nImage 2 is a reference for an item to copy: copy only the hat.'
      await expect.poll(() => box.inputValue()).toBe(typed)
      await expect.poll(() => page.locator('[data-image-notes-hint]').count()).toBe(0)
      await box.press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      const [, text, sent] = (await calls(page, 'send'))[0].args as [
        string,
        string,
        { attachments: unknown[] }
      ]
      // Exactly what the box showed, and the use and note on the image.
      expect(text).toBe(typed)
      expect(sent.attachments[1]).toMatchObject({
        role: 'reference',
        purpose: 'item',
        note: 'copy only the hat'
      })
    } finally {
      await closePage(page)
    }
  })
})
