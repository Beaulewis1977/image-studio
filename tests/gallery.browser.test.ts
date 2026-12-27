// Browser test: the gallery (Phase 4) over the stub API with sample images —
// the grid and its ARIA, the keyboard (arrows, Home/End, Space, Shift,
// Ctrl+A, Escape, F, 1–5), search, filter chips, uploads left out of All,
// missing files, the list view and the empty states.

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
      // Every tile with a file asks for its thumbnail (StrictMode once left them
      // with no src at all). This browser can't load studio-asset://, so a tile
      // that asked shows "No preview"; one that never asked stays a blank <img>.
      await expect
        .poll(() =>
          page.locator('#gallery-cell-img-1').evaluate((el) => {
            const img = el.querySelector('img')
            if (img) return img.getAttribute('src') ?? 'no src'
            return el.textContent?.includes('No preview') ? 'asked' : 'nothing'
          })
        )
        .toBe('asked')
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

  it('the Provider filter (Phase 9a): Google’s images apart from OpenAI’s', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('[data-filter-chip="Provider"] button').first().click()
      await page.getByRole('checkbox', { name: /^Google Gemini \(1\)/ }).click()
      await expect.poll(() => shown(page)).toEqual(['img-8'])
      await page.keyboard.press('Escape')
      await page
        .locator('[data-filter-chip="Provider"]')
        .getByRole('button', { name: /Clear Provider/ })
        .click()
      await expect.poll(() => shown(page)).toHaveLength(7)
    } finally {
      await closePage(page)
    }
  })

  it('uploads show in All when Settings → Gallery says so', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('Control+,')
      await settingsArrived(page)
      await page.getByRole('switch', { name: 'Show uploaded images in All' }).click()
      await page.locator('[data-settings-sidebar]').waitFor()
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

describe('Gallery: the detail panel, collections and the palette', () => {
  it('Enter opens the panel: prompt, origin, models, file, chat link, versions; Escape closes it', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('[data-gallery-grid]').focus()
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('Enter')
      const panel = page.locator('[data-detail-panel="img-2"]')
      await panel.waitFor()
      expect(await panel.locator('[data-detail-name]').textContent()).toBe('red fox at night')
      const facts = await panel.locator('[data-detail-facts]').textContent()
      expect(facts).toMatch(/OriginEdit/)
      expect(facts).toMatch(/Image modelOpenAI · /)
      expect(facts).toMatch(/Size1024×1024/)
      expect(await panel.locator('[data-detail-path]').textContent()).toMatch(
        /^C:\\Users\\alex\\Pictures\\Image Studio\\/
      )
      // The location opens its folder (the file selected), and can be copied.
      await panel.locator('[data-detail-path]').click()
      await expect
        .poll(async () => (await calls(page)).filter((c) => c.name === 'showImageInFolder'))
        .toEqual([{ name: 'showImageInFolder', args: ['img-2'] }])
      await panel.getByRole('button', { name: 'Copy location' }).click()
      await expect.poll(() => page.getByText('Location copied').count()).toBeGreaterThan(0)
      // Its versions: the original and this edit.
      expect(await panel.locator('[data-detail-versions] [role="treeitem"]').count()).toBe(2)
      await page.locator('[data-gallery-grid]').focus()
      await page.keyboard.press('Escape')
      await expect.poll(() => panel.count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('the chat link opens the chat it came from', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-1').click()
      await page.keyboard.press('Enter')
      await page.locator('[data-detail-panel="img-1"] [data-open-chat]').click()
      await page.locator('[data-chat]').waitFor()
      expect(await page.locator('[data-chat]').getAttribute('data-chat')).toBe('s-1')
    } finally {
      await closePage(page)
    }
  })

  it('tool output says which tool and add-on made it', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-6').click()
      await page.keyboard.press('Enter')
      const facts = page.locator('[data-detail-panel="img-6"] [data-detail-facts]')
      await expect
        .poll(() => facts.textContent())
        .toMatch(/OriginTool output · code-sandbox.*Made byrun_python · hosted tool code-sandbox/)
    } finally {
      await closePage(page)
    }
  })

  it('stars, tags and collections from the panel', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-8').click()
      await page.keyboard.press('Enter')
      const panel = page.locator('[data-detail-panel="img-8"]')
      await panel.getByRole('radio', { name: '3 stars' }).click()
      const tag = panel.getByLabel('Add a tag')
      await tag.fill('poster, Night ')
      await tag.press('Enter')
      await panel.getByRole('button', { name: 'Add to collection' }).click()
      await page.getByRole('checkbox', { name: 'Book covers' }).click()
      const log = (await calls(page)).filter((c) => c.name === 'updateImages').map((c) => c.args)
      expect(log).toEqual([
        [['img-8'], { rating: 3 }],
        [['img-8'], { setTags: ['poster', 'Night'] }],
        [['img-8'], { addCollections: ['c-2'] }]
      ])
      await expect
        .poll(() => panel.locator('[data-tag-editor]').textContent())
        .toMatch(/posterNight/)
    } finally {
      await closePage(page)
    }
  })

  it('collections: make, rename and reorder them', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('[data-filter-chip="Collection"] button').first().click()
      await page.locator('[data-manage-collections]').click()
      const dialog = page.getByRole('dialog', { name: 'Collections' })
      await dialog.getByRole('textbox', { name: 'New collection name' }).fill('Posters')
      await dialog.getByRole('button', { name: 'Add' }).click()
      await expect.poll(() => dialog.locator('[data-collections-list] li').count()).toBe(3)
      await dialog.getByRole('button', { name: 'Rename Posters' }).click()
      await dialog.getByRole('textbox', { name: 'New name for Posters' }).fill('Prints')
      await dialog.getByRole('button', { name: 'Save the name' }).click()
      await dialog.getByRole('button', { name: 'Move Prints up' }).click()
      await expect
        .poll(() => dialog.locator('[data-collections-list] li').allTextContents())
        .toEqual(['Brand kit picks', 'Prints', 'Book covers'])
    } finally {
      await closePage(page)
    }
  })

  it('the palette finds images and opens the gallery on one', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('Control+k')
      await page.keyboard.type('night sky')
      const hit = page.locator('[data-image-hits] [cmdk-item]').first()
      await expect.poll(() => hit.textContent()).toMatch(/night sky/)
      await hit.click()
      await page.locator('[data-detail-panel="img-8"]').waitFor()
      await expect
        .poll(() => page.locator('[data-gallery-grid]').getAttribute('aria-activedescendant'))
        .toBe('gallery-cell-img-8')
    } finally {
      await closePage(page)
    }
  })

  it('“Use in a new chat” attaches the image to a new chat', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-3').click()
      await page.keyboard.press('Enter')
      await page.getByRole('button', { name: 'Use in a new chat' }).click()
      await page.locator('[data-chat]').waitFor()
      expect((await calls(page)).some((c) => c.name === 'createSession')).toBe(true)
      await expect.poll(() => page.locator('[data-tray-item]').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })
})

describe('Gallery: files and the Trash', () => {
  it('Delete moves the selection to the Trash (one item); Undo restores it', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-3').click()
      await page.locator('#gallery-cell-img-4').click({ modifiers: ['Control'] })
      await page.keyboard.press('Delete')
      await expect.poll(() => shown(page)).not.toContain('img-3')
      const log = await calls(page)
      expect(new Set(log.find((c) => c.name === 'trashImages')!.args[0] as string[])).toEqual(
        new Set(['img-3', 'img-4'])
      )
      await page.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(() => shown(page)).toContain('img-3')
      expect((await calls(page)).some((c) => c.name === 'restoreFromTrash')).toBe(true)
    } finally {
      await closePage(page)
    }
  })

  it('F2 renames (the file too) and says the new file name', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-8').click()
      await page.keyboard.press('F2')
      const input = page.locator('[data-rename-input]')
      await input.fill('Starry night')
      await input.press('Enter')
      await expect
        .poll(() => page.locator('[data-sonner-toast]').first().textContent())
        .toMatch(/Renamed: Starry night\.png/)
      expect((await calls(page)).find((c) => c.name === 'renameImage')!.args).toEqual([
        'img-8',
        'Starry night'
      ])
      await expect
        .poll(() => page.locator('[data-detail-panel="img-8"] [data-detail-name]').textContent())
        .toBe('Starry night')
    } finally {
      await closePage(page)
    }
  })

  it('a file open in another app: the rename says so, and the name stays', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery({ renameBusy: true })
    try {
      await page.locator('#gallery-cell-img-8').click()
      await page.keyboard.press('Enter')
      await page.locator('[data-rename]').click()
      await page.locator('[data-rename-input]').fill('Other')
      await page.locator('[data-rename-input]').press('Enter')
      await expect
        .poll(() => page.locator('[data-sonner-toast]').first().textContent())
        .toMatch(/open in another app.*Nothing was renamed/)
      expect(await page.locator('[data-rename-input]').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('Locate… on a missing file: shows what it found, then offers the others in that folder', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-7').click()
      await page.keyboard.press('Enter')
      await page.locator('[data-file-state="missing"] [data-locate]').click()
      const check = page.locator('[data-locate-check="different"]')
      await check.waitFor()
      expect(await check.textContent()).toMatch(
        /looks different.*1024×1536.*copy goes into the library/
      )
      await check.getByRole('button', { name: 'Use it anyway' }).click()
      const others = page.locator('[data-locate-others]')
      await others.getByRole('button', { name: 'Link 1 image' }).click()
      const log = await calls(page)
      expect(log.find((c) => c.name === 'locate')!.args).toEqual(['img-7', 'tok-locate'])
      expect(log.find((c) => c.name === 'locateOthers')!.args).toEqual([
        [{ id: 'img-8', token: 'tok-other' }]
      ])
    } finally {
      await closePage(page)
    }
  })

  it('Import from library folder lists what it found and adds only the ticked ones', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('[data-gallery-menu]').click()
      await page.getByRole('menuitem', { name: /Import from library folder/ }).click()
      const dialog = page.locator('[data-import-dialog]')
      await expect.poll(() => dialog.locator('[data-import-files] li').count()).toBe(2)
      await dialog.getByRole('checkbox', { name: 'dropped.png' }).click()
      await dialog.locator('[data-import-run]').click()
      expect((await calls(page)).find((c) => c.name === 'importFiles')!.args).toEqual([
        'tok-scan',
        ['2']
      ])
    } finally {
      await closePage(page)
    }
  })

  it('the Trash restores one image from a bulk item; the rest stay', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-3').click()
      await page.locator('#gallery-cell-img-4').click({ modifiers: ['Control'] })
      await page.keyboard.press('Delete')
      await expect.poll(() => shown(page)).not.toContain('img-3')
      await page
        .locator('[data-main-sidebar]')
        .getByRole('button', { name: /^Trash/ })
        .click()
      const item = page.locator('[data-trash-images]').first()
      await item.locator('summary').click()
      await item.locator('[data-restore-image="img-4"]').click()
      await expect
        .poll(() => page.locator('[data-trash-list]').textContent())
        .toMatch(/Image “neon city”/)
      const r = (await calls(page)).filter((c) => c.name === 'restoreFromTrash').at(-1)!
      expect(r.args[1]).toEqual(['img-4'])
    } finally {
      await closePage(page)
    }
  })

  it('a collection moves to the Trash (its images untouched)', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('[data-gallery-menu]').click()
      await page.getByRole('menuitem', { name: /Manage collections/ }).click()
      await page.getByRole('button', { name: 'Move Book covers to the Trash' }).click()
      expect((await calls(page)).find((c) => c.name === 'trashCollection')!.args).toEqual(['c-2'])
      await expect
        .poll(() => page.locator('[data-collections-list] li').allTextContents())
        .toEqual(['Brand kit picks'])
    } finally {
      await closePage(page)
    }
  })
})

describe('Gallery: the bulk bar, export and compare', () => {
  it('the bulk bar: favorite, tag and Trash many at once', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-2').click()
      await page.locator('#gallery-cell-img-3').click({ modifiers: ['Shift'] })
      const bar = page.locator('[data-bulk-bar]')
      expect(await bar.textContent()).toMatch(/2 images selected/)
      await bar.getByRole('button', { name: 'Favorite' }).click()
      await bar.getByRole('button', { name: /Tag/ }).click()
      await page.getByRole('textbox', { name: 'Tags to add' }).fill('cover, draft')
      await page.getByRole('textbox', { name: 'Tags to add' }).press('Enter')
      const updates = (await calls(page))
        .filter((c) => c.name === 'updateImages')
        .map((c) => c.args)
      expect(updates).toEqual([
        [['img-2', 'img-3'], { favorite: true }],
        [['img-2', 'img-3'], { addTags: ['cover', 'draft'] }]
      ])
      await page.keyboard.press('Escape')
      await bar.locator('[data-bulk-trash]').click()
      await expect.poll(() => shown(page)).not.toContain('img-2')
    } finally {
      await closePage(page)
    }
  })

  it('Export shows exactly what each file includes before writing anything', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-1').click()
      await page.keyboard.press('e')
      const dialog = page.locator('[data-export-dialog]')
      await expect
        .poll(() => dialog.locator('[data-export-metadata]').textContent())
        .toMatch(/"app": "Image Studio",\s+"prompt": "a red fox, soft light"/)
      expect(await dialog.locator('[data-export-location]').textContent()).toMatch(/GPS location/)
      expect(await dialog.locator('[data-export-carried]').textContent()).toMatch(/ICC profile/)
      // Cost is off by default; turning it on shows it in the preview.
      expect(await dialog.locator('[data-export-metadata]').textContent()).not.toMatch(/costUsd/)
      await dialog.getByRole('checkbox', { name: 'Cost' }).click()
      await expect
        .poll(() => dialog.locator('[data-export-metadata]').textContent())
        .toMatch(/costUsd/)
      // Nothing was written yet.
      expect((await calls(page)).some((c) => c.name === 'exportImages')).toBe(false)
      await dialog.locator('[data-export-run]').click()
      const run = (await calls(page)).find((c) => c.name === 'exportImages')!
      expect(run.args[0]).toEqual(['img-1'])
      expect(run.args[1]).toMatchObject({ metadata: 'sidecar', removeLocation: true })
      expect((run.args[1] as { fields: string[] }).fields).toContain('cost')
      await expect
        .poll(() => page.locator('[data-sonner-toast]').first().textContent())
        .toMatch(/Exported 1 image/)
    } finally {
      await closePage(page)
    }
  })

  it('Compare: 2–4 images side by side with what differs; swipe for two', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-1').click()
      await page.locator('#gallery-cell-img-2').click({ modifiers: ['Control'] })
      await page.locator('#gallery-cell-img-3').click({ modifiers: ['Control'] })
      await page.keyboard.press('c')
      const side = page.locator('[data-compare-side]')
      await expect.poll(() => side.locator('img').count()).toBe(3)
      // Model differs (2.6 / 2.5 / 2.6); the size of img-3 differs (1536 wide).
      expect(await page.locator('[data-compare-row="Model"]').getAttribute('data-differ')).toBe(
        'true'
      )
      expect(await page.locator('[data-compare-row="Size"]').getAttribute('data-differ')).toBe(
        'true'
      )
      await page.keyboard.press('Escape')
      await page.locator('#gallery-cell-img-3').click({ modifiers: ['Control'] })
      await page.locator('[data-bulk-bar]').getByRole('button', { name: 'Compare' }).click()
      await page.getByRole('radio', { name: 'Swipe' }).click()
      await page.locator('[data-compare-swipe]').waitFor()
      const divider = page.getByRole('slider', { name: 'Divider' })
      await divider.focus()
      await page.keyboard.press('ArrowLeft')
      expect(Number(await divider.getAttribute('aria-valuenow'))).toBe(49)
    } finally {
      await closePage(page)
    }
  })

  it('Compare: an animated SVG shows its still with reduce motion on, and plays without', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    for (const motion of ['reduce', 'no-preference'] as const) {
      const page = await openGallery()
      try {
        await page.emulateMedia({ reducedMotion: motion })
        await page.evaluate(() => {
          type Img = Record<string, unknown> & { id: string }
          const g = (globalThis as unknown as { stub: { gallery: { images: Img[] } } }).stub.gallery
          const svg = { format: 'svg', mime: 'image/svg+xml', width: 400, height: 300 }
          const checked = { svgDrawn: { check: 2, sha256: 'x', ok: true } }
          g.images = g.images.map((i) =>
            i.id === 'img-1'
              ? { ...i, ...svg, ...checked, animated: true }
              : i.id === 'img-2'
                ? { ...i, ...svg, ...checked }
                : i
          )
        })
        await page.locator('#gallery-cell-img-1').click()
        await page.locator('#gallery-cell-img-2').click({ modifiers: ['Control'] })
        await page.keyboard.press('c')
        const shown = page.locator('[data-compare-side] img')
        await expect.poll(() => shown.count()).toBe(2)
        const srcs = await shown.evaluateAll((els) =>
          els.map((e) => (e as unknown as { getAttribute(n: string): string }).getAttribute('src'))
        )
        // One known not to move is always the SVG itself, sharp.
        expect(srcs).toEqual([
          motion === 'reduce' ? 'studio-asset://img-1/thumb-512' : 'studio-asset://img-1',
          'studio-asset://img-2'
        ])
      } finally {
        await closePage(page)
      }
    }
  })

  it('Compare needs 2 to 4 images', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openGallery()
    try {
      await page.locator('#gallery-cell-img-1').click()
      expect(
        await page.locator('[data-bulk-bar]').getByRole('button', { name: 'Compare' }).isDisabled()
      ).toBe(true)
    } finally {
      await closePage(page)
    }
  })
})
