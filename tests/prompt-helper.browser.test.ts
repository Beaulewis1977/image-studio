// Browser test (Phase 14b) over the in-memory stub: the tray's numbers, uses
// and notes, and Direct mode's "Add image notes to prompt" (the block goes
// into your text where you see it; nothing is added at Send).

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

describe('Write the prompt', () => {
  it('sends a helper message, shows the Prompt card; Use in Direct, Edit and Try again never send an image', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const box = page.getByRole('textbox', { name: 'Message' })
      // Only in Direct mode.
      await page.getByRole('radio', { name: 'Chat', exact: true }).click()
      expect(await page.locator('[data-write-prompt]').count()).toBe(0)
      await page.getByRole('radio', { name: 'Direct' }).click()
      await box.fill('frog sticker')
      // Its own estimate shows on the button first.
      await page.locator('[data-helper-estimate]').waitFor()
      await page.locator('[data-write-prompt]').click()
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      const [, words, first] = (await calls(page, 'send'))[0].args as [
        string,
        string,
        { mode: string; helper?: boolean }
      ]
      expect(words).toBe('frog sticker')
      expect(first).toMatchObject({ mode: 'general', helper: true })
      // The composer keeps your words.
      expect(await box.inputValue()).toBe('frog sticker')
      const card = page.locator('[data-prompt-card]')
      await expect
        .poll(() => card.locator('[data-helper-prompt]').textContent())
        .toBe('A small green frog sticker, flat colours, thick outline.')
      await expect
        .poll(() => card.locator('[data-helper-settings]').textContent())
        .toContain('Background → Transparent, Format → PNG')
      await page.locator('[data-helper-request]').waitFor()
      // Use in Direct: the prompt (without the Settings line) in the composer; nothing sent.
      await card.locator('[data-use-in-direct]').click()
      await expect
        .poll(() => box.inputValue())
        .toBe('A small green frog sticker, flat colours, thick outline.')
      expect(await calls(page, 'send')).toHaveLength(1)
      expect(await page.getByRole('radio', { name: 'Direct' }).getAttribute('aria-checked')).toBe(
        'true'
      )
      // Edit: your rough request back.
      await card.locator('[data-helper-edit]').click()
      await expect.poll(() => box.inputValue()).toBe('frog sticker')
      expect(await calls(page, 'send')).toHaveLength(1)
      // Try again: the same request as a new helper message.
      await card.locator('[data-helper-again]').click()
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(2)
      expect((await calls(page, 'send'))[1].args[2]).toMatchObject({
        mode: 'general',
        helper: true
      })
      await expect.poll(() => page.locator('[data-prompt-card]').count()).toBe(2)
      // Use in Direct, change it, and Send: Direct, exactly the box's text, linked to the reply.
      await page.locator('[data-prompt-card]').last().locator('[data-use-in-direct]').click()
      await expect.poll(() => box.inputValue()).toContain('frog sticker,')
      await box.fill('A small green frog sticker, flat colours.')
      await box.press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(3)
      const [, text, sent] = (await calls(page, 'send'))[2].args as [
        string,
        string,
        { mode: string; promptBy?: string; helper?: boolean }
      ]
      expect(text).toBe('A small green frog sticker, flat colours.')
      expect(sent.mode).toBe('direct')
      expect(sent.helper).toBeUndefined()
      expect(sent.promptBy).toMatch(/^m-a/)
    } finally {
      await closePage(page)
    }
  })
})

describe('presets with images and skills', () => {
  it('Save current as preset takes the tray’s references; picking it brings them and its skill; a missing one is said', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.getByRole('radio', { name: 'Chat', exact: true }).click()
      await nextAttach(page, ['photo.png', 'ref.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      const items = page.locator('[data-tray-item]')
      await expect.poll(() => items.count()).toBe(2)
      const ids = await items.evaluateAll((els) =>
        els.map((e) => e.getAttribute('data-tray-item')!)
      )
      // Both as references; the second for its style.
      await items.first().hover()
      await page.getByRole('button', { name: 'Options for photo.png' }).click()
      await page.getByRole('menuitem', { name: 'Use as a reference only' }).click()
      await items.nth(1).hover()
      await page.getByRole('button', { name: 'Options for ref.png' }).click()
      await page.getByRole('menuitemradio', { name: 'Style' }).click()
      // Save current as preset: the images come along, with their use.
      await page.locator('[data-style-picker]').click()
      await page.getByRole('button', { name: /Save current as preset/ }).click({ timeout: 15_000 })
      const editor = page.locator('[data-preset-editor]')
      await editor.waitFor({ state: 'visible', timeout: 15_000 })
      await expect.poll(() => editor.locator('[data-preset-image]').count()).toBe(2)
      await editor.getByLabel('Preset name').fill('Kit')
      await editor.getByRole('checkbox', { name: 'Preset pins exact-text' }).click()
      await editor.getByRole('button', { name: 'Make preset' }).click()
      await expect.poll(async () => (await calls(page, 'savePreset')).length).toBe(1)
      const saved = (await calls(page, 'savePreset'))[0].args[0] as {
        references: { assetId: string; purpose?: string }[]
        options: { skills?: string[] }
      }
      expect(saved.references).toEqual([{ assetId: ids[0] }, { assetId: ids[1], purpose: 'style' }])
      expect(saved.options.skills).toEqual(['exact-text'])
      // Empty the tray; the first image is now "in the Trash".
      for (const name of ['photo.png', 'ref.png'])
        await page.getByRole('button', { name: `Remove ${name}` }).click({ force: true })
      await expect.poll(() => items.count()).toBe(0)
      await page.evaluate((id) => {
        ;(globalThis as unknown as { stub: { goneAssets: string[] } }).stub.goneAssets = [id]
      }, ids[0])
      // Pick it: the image that's there comes in, numbered, with its use; the skill is pinned.
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-menu]').getByText('Kit', { exact: true }).click()
      await expect.poll(() => items.count()).toBe(1)
      expect(await items.first().textContent()).toContain('1 · Style')
      await expect
        .poll(() => page.locator('[data-sonner-toast]').first().textContent())
        .toContain('1 image is missing')
      await expect
        .poll(() => page.locator('[data-skills-chip]').textContent())
        .toContain('Exact text in images')
      // Let it go: its image goes with it.
      await page.getByRole('button', { name: 'Remove the Kit style' }).click()
      await expect.poll(() => items.count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })
})

describe('starter presets', () => {
  it('Add starter presets adds them only when pressed', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      const list = page.locator('[data-preset-list="global"]')
      await list.waitFor()
      const before = await list.locator('[data-preset]').count()
      expect(await calls(page, 'addStarterPresets')).toEqual([])
      await list.locator('[data-add-starters]').click()
      await expect.poll(async () => (await calls(page, 'addStarterPresets')).length).toBe(1)
      await expect.poll(() => list.locator('[data-preset]').count()).toBe(before + 5)
      expect(await list.textContent()).toContain('Text-heavy')
    } finally {
      await closePage(page)
    }
  })
})
