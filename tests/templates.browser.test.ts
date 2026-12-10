// Browser test (Phase 14c; from commit ab1a0fd) over the in-memory stub: template presets. Paint
// a mask, save it with a preset ("Save current as preset…"), pick the
// preset: the template goes first as the image to edit, with its mask; with
// your own image to edit already there, you choose (never two).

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
  h = await startApp('templates-browser')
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

describe('template presets', () => {
  it('saves the image to edit and its mask with a preset; picking it puts them first; asks when you have one', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { presetTemplate: true })
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const items = page.locator('[data-tray-item]')
      await nextAttach(page, ['photo.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(() => items.count()).toBe(1)
      const frame = await items.first().getAttribute('data-tray-item')
      // Paint the window: a rectangle in the middle.
      await items.first().hover()
      await page.getByRole('button', { name: /Options for photo/ }).click()
      await page.getByRole('menuitem', { name: /Paint a mask/ }).click()
      const mask = page.locator('[data-mask-editor="mask"]')
      await expect.poll(() => mask.getAttribute('data-ready')).toBe('true')
      await page.keyboard.press('r')
      await page.keyboard.press('Enter')
      await mask.locator('[data-save-layer]').click()
      await expect.poll(() => mask.count()).toBe(0)
      await expect.poll(() => page.locator('[data-tray-item] [title="Has a mask"]').count()).toBe(1)
      // Save current as preset: the image to edit is the template, with its mask.
      await page.locator('[data-style-picker]').click()
      await page.getByRole('button', { name: /Save current as preset/ }).click({ timeout: 15_000 })
      const editor = page.locator('[data-preset-editor]')
      await editor.waitFor({ state: 'visible', timeout: 15_000 })
      await editor.locator('[data-preset-template]').waitFor()
      expect(await editor.locator('[data-preset-paint-mask]').textContent()).toBe(
        'Change the mask…'
      )
      await editor.getByLabel('Preset name').fill('Frame')
      await editor.getByLabel('Preset text').fill('Paint only the masked window.')
      await editor.getByRole('button', { name: 'Make preset' }).click()
      await expect.poll(async () => (await calls(page, 'savePreset')).length).toBe(1)
      const saved = (await calls(page, 'savePreset'))[0].args[0] as {
        references: unknown[]
        template?: { assetId: string; maskId?: string }
      }
      expect(saved.template).toEqual({
        assetId: frame,
        maskId: expect.stringMatching(/^mask-/)
      })
      expect(saved.references).toEqual([])
      // An empty tray: picking it brings the template first, as the image to edit, with its mask.
      await page.getByRole('button', { name: 'Remove photo.png' }).click({ force: true })
      await expect.poll(() => items.count()).toBe(0)
      const pick = async (): Promise<void> => {
        await page.locator('[data-style-picker]').click()
        await page.locator('[data-style-menu]').getByText('Frame', { exact: true }).click()
      }
      await pick()
      await expect.poll(() => items.count()).toBe(1)
      expect(await items.first().textContent()).toContain('1 · Edit')
      expect(await items.first().locator('[title="Has a mask"]').count()).toBe(1)
      await page.getByRole('button', { name: 'Remove the Frame style' }).click()
      await expect.poll(() => items.count()).toBe(0)
      // Your own image to edit is there: Replace, or Cancel (nothing changes).
      await nextAttach(page, ['ref.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(() => items.count()).toBe(1)
      expect(await items.first().textContent()).toContain('1 · Edit')
      await pick()
      const ask = page.locator('[data-template-ask]')
      await ask.waitFor()
      expect(await ask.textContent()).toContain(
        'Your image stays as a reference; its mask is removed.'
      )
      await ask.getByRole('button', { name: 'Cancel' }).click()
      await expect.poll(() => ask.count()).toBe(0)
      expect(await page.getByRole('button', { name: 'Remove the Frame style' }).count()).toBe(0)
      expect(await items.count()).toBe(1)
      expect(await items.first().textContent()).toContain('1 · Edit')
      // Replace: the template is the one image to edit; yours is a reference.
      await pick()
      await ask.waitFor()
      await ask.getByRole('button', { name: 'Replace' }).click()
      await expect.poll(() => items.count()).toBe(2)
      expect(await items.first().getAttribute('data-tray-item')).toBe(frame)
      expect(await items.first().textContent()).toContain('1 · Edit')
      expect(await items.nth(1).textContent()).toContain('2 · Ref')
      // Another template preset over this one asks too; Cancel changes nothing.
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-menu]').getByText('Product photo', { exact: true }).click()
      await ask.waitFor()
      expect(await ask.textContent()).toContain('Replace the current template with this one?')
      expect(await ask.textContent()).not.toContain('reference')
      await ask.getByRole('button', { name: 'Cancel' }).click()
      await expect.poll(() => ask.count()).toBe(0)
      expect(await items.count()).toBe(2)
      expect(await items.first().getAttribute('data-tray-item')).toBe(frame)
      // Removing the preset removes only the template: yours stays a reference.
      await page.getByRole('button', { name: 'Remove the Frame style' }).click()
      await expect.poll(() => items.count()).toBe(1)
      expect(await items.first().getAttribute('data-tray-item')).not.toBe(frame)
      expect(await items.first().textContent()).toContain('1 · Ref')
    } finally {
      await closePage(page)
    }
  })
})

describe('editing a template preset', () => {
  it('a save that didn’t touch the template doesn’t send it (never dropped); removing it sends null', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { presetTemplate: true })
    try {
      await page.keyboard.press('Control+,')
      await settingsArrived(page)
      const row = page.locator('[data-setting-id="presets.list"]')
      await row.waitFor()
      const edit = async (): Promise<ReturnType<Page['locator']>> => {
        await row.getByRole('button', { name: /^Edit Product photo/ }).click()
        const editor = page.locator('[data-preset-editor]')
        await editor.waitFor()
        return editor
      }
      let editor = await edit()
      await editor.locator('[data-preset-template]').waitFor()
      await editor.getByLabel('Preset text').fill('studio light, sharp')
      await editor.getByRole('button', { name: 'Save' }).click()
      await expect.poll(async () => (await calls(page, 'savePreset')).length).toBe(1)
      const first = (await calls(page, 'savePreset'))[0].args[0] as Record<string, unknown>
      // Not touched: the field isn't sent, so the stored template stays.
      expect('template' in first).toBe(false)
      editor = await edit()
      await editor.locator('[data-preset-template]').waitFor()
      await editor.getByRole('button', { name: 'Remove the template from the preset' }).click()
      await editor.getByRole('button', { name: 'Save' }).click()
      await expect.poll(async () => (await calls(page, 'savePreset')).length).toBe(2)
      const second = (await calls(page, 'savePreset'))[1].args[0] as Record<string, unknown>
      expect(second.template).toBeNull()
    } finally {
      await closePage(page)
    }
  })
})
