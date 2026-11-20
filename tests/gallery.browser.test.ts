// Browser test: the gallery (Phase 4) over the stub API with sample images —
// the grid and its ARIA, the keyboard (arrows, Home/End, Space, Shift,
// Ctrl+A, Escape, F, 1–5), search, filter chips, uploads left out of All,
// missing files, the list view and the empty states.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'
import type { StubOptions } from './browser/types'

let h: Harness | undefined

beforeAll(async () => {
  h = await startApp('gallery-browser')
})
afterAll(async () => {
  await stopApp(h)
})

const calls = (page: Page) =>
  page.evaluate(
    () =>
      (globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } }).stub.calls
  )

async function openGallery(opts: StubOptions = {}): Promise<Page> {
  const page = await openApp(h!, opts)
  await page
    .locator('[data-main-sidebar]')
    .getByRole('button', { name: /^Gallery/ })
    .click()
  await page.locator('[data-gallery-grid] [role="gridcell"]').first().waitFor()
  return page
}

const shown = (page: Page) =>
  page
    .locator('[data-gallery-grid] [role="gridcell"]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-gallery-id')))
const active = (page: Page) =>
  page.locator('[data-gallery-grid]').getAttribute('aria-activedescendant')

describe('Gallery', () => {
  it('shows every image except uploads, layers and sent copies; a grid screen readers can use', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      // img-5 is an upload, img-9 a mask, img-10 a copy made to send.
      expect(await shown(page)).toEqual([
        'img-1',
        'img-2',
        'img-3',
        'img-4',
        'img-6',
        'img-7',
        'img-8'
      ])
      const grid = page.locator('[data-gallery-grid]')
      expect(await grid.getAttribute('role')).toBe('grid')
      expect(await grid.getAttribute('aria-multiselectable')).toBe('true')
      expect(Number(await grid.getAttribute('aria-rowcount'))).toBeGreaterThan(0)
      expect(await page.locator('#gallery-cell-img-1').getAttribute('aria-label')).toMatch(
        /^red fox, 1024×1024, favorite, 5 stars, /
      )
      expect(await page.locator('#gallery-cell-img-7').getAttribute('aria-label')).toMatch(
        /file missing/
      )
      expect(await page.locator('#gallery-cell-img-7').textContent()).toMatch(/File missing/)
      await expect
        .poll(() => page.locator('[data-gallery-announce]').textContent())
        .toBe('7 images')
    } finally {
      await closePage(page)
    }
  })

  it('the keyboard: arrows, Home/End, Space, Shift, Ctrl+A, Escape', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('[data-gallery-grid]').focus()
      expect(await active(page)).toBe('gallery-cell-img-1')
      await page.keyboard.press('ArrowRight')
      expect(await active(page)).toBe('gallery-cell-img-2')
      await page.keyboard.press('End')
      const endId = await active(page)
      await page.keyboard.press('Home')
      expect(await active(page)).toBe('gallery-cell-img-1')
      expect(endId).not.toBe('gallery-cell-img-1')
      await page.keyboard.press('Space')
      expect(await page.locator('#gallery-cell-img-1').getAttribute('aria-selected')).toBe('true')
      await page.keyboard.press('Shift+ArrowRight')
      await page.keyboard.press('Shift+ArrowRight')
      await expect
        .poll(() => page.locator('[role="gridcell"][aria-selected="true"]').count())
        .toBe(3)
      await page.keyboard.press('Control+a')
      await expect
        .poll(() => page.locator('[data-gallery-announce]').textContent())
        .toBe('7 images, 7 selected')
      await page.keyboard.press('Escape')
      await expect
        .poll(() => page.locator('[role="gridcell"][aria-selected="true"]').count())
        .toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('F favorites and 1–5 rate the selection (or the focused image); 0 clears', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-3').click()
      await page.keyboard.press('f')
      await page.keyboard.press('4')
      await page.keyboard.press('0')
      const log = (await calls(page)).filter((c) => c.name === 'updateImages')
      expect(log.map((c) => c.args)).toEqual([
        [['img-3'], { favorite: true }],
        [['img-3'], { rating: 4 }],
        [['img-3'], { rating: null }]
      ])
      // Ctrl-click adds to the selection; F on two (one already a favorite) favorites both.
      await page.locator('#gallery-cell-img-4').click({ modifiers: ['Control'] })
      await page.keyboard.press('f')
      const last = (await calls(page)).filter((c) => c.name === 'updateImages').at(-1)!
      expect(new Set(last.args[0] as string[])).toEqual(new Set(['img-3', 'img-4']))
    } finally {
      await closePage(page)
    }
  })

  it('search: prompts, names and tags; Escape clears; no match says so', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      const search = page.locator('[data-gallery-search]')
      await search.fill('fox')
      await expect.poll(() => shown(page)).toEqual(['img-1', 'img-2'])
      expect(await page.locator('[data-gallery-count]').textContent()).toBe('2 of 7 images')
      await search.fill('brand')
      await expect.poll(() => shown(page)).toEqual(['img-1', 'img-3'])
      await search.fill('zzzz nothing')
      await expect
        .poll(() => page.locator('[data-empty-state]').textContent())
        .toMatch(/No images match/)
      await search.focus()
      await page.keyboard.press('Escape')
      await expect.poll(() => shown(page)).toHaveLength(7)
    } finally {
      await closePage(page)
    }
  })

  it('filter chips with counts: Origin (uploads, tool output), Favorites, Missing files, Clear all', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('[data-filter-chip="Favorites"]').click()
      await expect.poll(() => shown(page)).toEqual(['img-1', 'img-4'])
      await page.getByRole('button', { name: 'Clear all' }).click()
      await expect.poll(() => shown(page)).toHaveLength(7)

      await page.locator('[data-filter-chip="Origin"] button').first().click()
      await page.getByRole('checkbox', { name: /^Uploaded \(1\)/ }).click()
      await expect.poll(() => shown(page)).toEqual(['img-5'])
      // The add-on list counts with the other filters on: tool outputs only.
      await page.getByRole('checkbox', { name: /^Uploaded/ }).click()
      await page.getByRole('checkbox', { name: /^Tool output \(1\)/ }).click()
      await expect.poll(() => shown(page)).toEqual(['img-6'])
      await page.getByRole('checkbox', { name: /^code-sandbox \(1\)/ }).click()
      await expect.poll(() => shown(page)).toEqual(['img-6'])
      await page.keyboard.press('Escape')
      await page
        .locator('[data-filter-chip="Origin"]')
        .getByRole('button', { name: /Clear Origin/ })
        .click()
      await expect.poll(() => shown(page)).toHaveLength(7)

      await page.locator('[data-filter-chip="Missing files"]').click()
      await expect.poll(() => shown(page)).toEqual(['img-7'])
    } finally {
      await closePage(page)
    }
  })

  it('uploads show in All when Settings → Gallery says so', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('Control+,')
      await page.getByRole('switch', { name: 'Show uploaded images in All' }).click()
      await page.locator('[data-main-sidebar], [data-settings-sidebar]').first().waitFor()
      await page.keyboard.press('Alt+ArrowLeft')
      await page
        .locator('[data-main-sidebar]')
        .getByRole('button', { name: /^Gallery/ })
        .click()
      await expect.poll(() => shown(page)).toContain('img-5')
    } finally {
      await closePage(page)
    }
  })

  it('the list view, and a big gallery stays virtualized', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery({ galleryImages: 3000 })
    try {
      expect(await page.locator('[data-gallery-count]').textContent()).toBe('3,007 images')
      // Only the rows on screen (and a few around them) are in the page.
      expect(await page.locator('[role="gridcell"]').count()).toBeLessThan(200)
      await page.getByRole('radio', { name: 'List' }).click()
      await page.locator('[data-gallery-grid]').focus()
      await page.keyboard.press('Control+End')
      await expect.poll(() => active(page)).toBe('gallery-cell-img-3099')
      await expect.poll(() => page.locator('#gallery-cell-img-3099').isVisible()).toBe(true)
    } finally {
      await closePage(page)
    }
  })
})
