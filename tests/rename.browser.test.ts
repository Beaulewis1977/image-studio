// Browser test: renaming is easy to find (the follow-up before 0.4.0). A chat
// from the sidebar's ⋯ menu, its right-click menu and F2, and from the chat
// header (the pencil on the title, Rename in its ⋯ menu); a project from its
// menu (and Archive, back from the Archived screen); an image from a chat's
// image card (the gallery's rename: the file too, and the "open in another
// app" message) and from a gallery tile's right-click menu; and the ? sheet.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Locator, Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'
import type { StubOptions } from './browser/types'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('rename-browser')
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

/** The menu items' text (label, then any shortcut). */
const items = (menu: Locator): Promise<string[]> =>
  menu.getByRole('menuitem').evaluateAll((els) => els.map((e) => (e.textContent ?? '').trim()))
/** Whether the element has the keyboard focus. */
const focused = (l: Locator): Promise<boolean> => l.evaluate((el) => el.matches(':focus'))
const opacity = (l: Locator): Promise<string> =>
  l.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).opacity)
const toast = (page: Page) => page.locator('[data-sonner-toast]').first().textContent()
const side = (page: Page) => page.locator('[data-main-sidebar]')
const row = (page: Page, key: string) => side(page).locator(`[data-sidebar-row="${key}"]`)
type HeldRenames = { stub: { gallery: { renameHold: (() => void)[] | null } } }
/** Let the held rename go once the stub holds it (renameHold); later renames aren't held. */
const releaseRename = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    () => ((globalThis as unknown as HeldRenames).stub.gallery.renameHold?.length ?? 0) > 0,
    undefined,
    { timeout: 0 }
  )
  await page.evaluate(() => {
    const g = (globalThis as unknown as HeldRenames).stub.gallery
    const held = g.renameHold ?? []
    g.renameHold = null
    for (const r of held) r()
  })
}

describe('renaming a chat', () => {
  it('from the sidebar’s ⋯ menu: inline, Enter saves, the focus goes back to the row', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const r = row(page, 'recent:s-3')
      const more = r.locator('[data-row-menu]')
      // The ⋯ button shows on hover (and on focus), not before.
      expect(await opacity(more)).toBe('0')
      await r.hover()
      await expect.poll(() => opacity(more)).toBe('1')
      expect(await more.getAttribute('aria-label')).toBe('Actions for Cozy reading nook')
      await more.click()
      const menu = page.locator('[data-row-menu-content="recent:s-3"]')
      expect(await items(menu)).toEqual([
        'RenameF2',
        'Pin',
        'Archive',
        'Duplicate',
        'Move to project…',
        'Move to Trash'
      ])
      await menu.getByRole('menuitem', { name: /Rename/ }).click()
      const input = r.locator('[data-sidebar-rename]')
      await expect.poll(() => focused(input)).toBe(true)
      expect(await input.inputValue()).toBe('Cozy reading nook')
      // The whole name is selected, to type over it.
      expect(
        await input.evaluate((el) => {
          const i = el as unknown as { selectionStart: number; selectionEnd: number }
          return [i.selectionStart, i.selectionEnd]
        })
      ).toEqual([0, 'Cozy reading nook'.length])
      await input.fill('Reading corner')
      await input.press('Enter')
      await expect.poll(() => calls(page, 'renameSession')).toEqual([['s-3', 'Reading corner']])
      await expect
        .poll(() => r.locator('[data-row-main]').textContent())
        .toContain('Reading corner')
      await expect.poll(() => focused(r.locator('[data-row-main]'))).toBe(true)
    } finally {
      await closePage(page)
    }
  })

  it('F2 on a focused sidebar chat; Escape keeps the old name; the right-click menu pins', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const r = row(page, 'recent:s-3')
      await r.locator('[data-row-main]').focus()
      await page.keyboard.press('F2')
      const input = r.locator('[data-sidebar-rename]')
      await expect.poll(() => input.count()).toBe(1)
      await input.fill('Never saved')
      await input.press('Escape')
      await expect.poll(() => input.count()).toBe(0)
      expect(await calls(page, 'renameSession')).toEqual([])
      expect(await r.locator('[data-row-main]').textContent()).toContain('Cozy reading nook')

      // Shift+F10 opens the row's menu from the keyboard; Escape closes it.
      await r.locator('[data-row-main]').focus()
      await page.keyboard.press('Shift+F10')
      const menu = page.locator('[data-row-context="recent:s-3"]')
      await expect.poll(() => menu.count()).toBe(1)
      await page.keyboard.press('Escape')
      await expect.poll(() => menu.count()).toBe(0)

      // Right-click: the same menu, at the pointer.
      await r.locator('[data-row-main]').click({ button: 'right' })
      await expect.poll(() => menu.count()).toBe(1)
      await menu.getByRole('menuitem', { name: 'Pin' }).click()
      await expect.poll(() => row(page, 'pinned:s-3').count(), { timeout: 3000 }).toBe(1)

      // Rename from the right-click menu, saved by clicking away.
      await row(page, 'pinned:s-3').locator('[data-row-main]').click({ button: 'right' })
      await page
        .locator('[data-row-context="pinned:s-3"]')
        .getByRole('menuitem', { name: /Rename/ })
        .click()
      const field = row(page, 'pinned:s-3').locator('[data-sidebar-rename]')
      await expect.poll(() => focused(field)).toBe(true)
      await field.fill('Nook, pinned')
      await page.locator('main').click({ position: { x: 400, y: 300 } })
      await expect.poll(() => calls(page, 'renameSession')).toEqual([['s-3', 'Nook, pinned']])
    } finally {
      await closePage(page)
    }
  })

  it('from the chat header: a pencil on the title, and Rename in its ⋯ menu', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByText('Cozy reading nook').click()
      const title = page.locator('[data-chat-title]')
      await title.waitFor()
      const pencil = title.locator('[data-rename-hint]')
      expect(await opacity(pencil)).toBe('0')
      await title.hover()
      await expect.poll(() => opacity(pencil)).toBe('1')

      // The ⋯ menu's Rename.
      await page.getByRole('button', { name: 'Chat actions', exact: true }).click()
      const first = await page
        .locator('[data-chat-menu]')
        .getByRole('menuitem')
        .first()
        .textContent()
      expect(first?.trim()).toBe('Rename')
      await page.locator('[data-chat-menu]').getByRole('menuitem', { name: 'Rename' }).click()
      const input = page.locator('[data-chat-title-input]')
      await expect.poll(() => focused(input)).toBe(true)
      await input.fill('Reading nook, header')
      await input.press('Enter')
      await expect
        .poll(() => calls(page, 'renameSession'))
        .toEqual([['s-3', 'Reading nook, header']])
      await expect.poll(() => title.textContent()).toBe('Reading nook, header')

      // Clicking the title works too; Escape keeps the name.
      await title.click()
      await input.fill('nope')
      await input.press('Escape')
      await expect.poll(() => title.textContent()).toBe('Reading nook, header')
      expect(await calls(page, 'renameSession')).toHaveLength(1)
    } finally {
      await closePage(page)
    }
  })
})

describe('renaming a project', () => {
  it('its menu: Rename inline, and Archive (back from the Archived screen)', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const r = row(page, 'project:p-book')
      await r.hover()
      await r.locator('[data-row-menu]').click()
      const menu = page.locator('[data-row-menu-content="project:p-book"]')
      expect(await items(menu)).toEqual([
        'New chat in project',
        'Project settings',
        'RenameF2',
        'Pin',
        'Move up',
        'Move down',
        'Archive',
        'Move to Trash'
      ])
      await menu.getByRole('menuitem', { name: /Rename/ }).click()
      const input = r.locator('[data-sidebar-rename]')
      await expect.poll(() => focused(input)).toBe(true)
      await input.fill('Picture book: vol. 2')
      await input.press('Enter')
      await expect
        .poll(() => calls(page, 'renameProject'))
        .toEqual([['p-book', 'Picture book: vol. 2']])
      await expect
        .poll(() => r.locator('[data-row-main]').textContent())
        .toContain('Picture book: vol. 2')

      await r.locator('[data-row-main]').click({ button: 'right' })
      await page
        .locator('[data-row-context="project:p-book"]')
        .getByRole('menuitem', { name: 'Archive' })
        .click()
      await expect.poll(() => r.count()).toBe(0)
      await side(page)
        .getByRole('button', { name: /^Archived/ })
        .click()
      const archived = page.locator('[data-archived-projects]')
      await expect.poll(() => archived.textContent()).toContain('Picture book: vol. 2')
      await archived.getByRole('button', { name: 'Unarchive' }).click()
      await expect.poll(() => row(page, 'project:p-book').count()).toBe(1)
      expect(await calls(page, 'archiveProject')).toEqual([
        ['p-book', true],
        ['p-book', false]
      ])
    } finally {
      await closePage(page)
    }
  })
})

describe('renaming an image', () => {
  /** A chat (Isometric city block) whose reply has a gallery image (img-8, “night sky”). */
  async function chatWithImage(opts: StubOptions = {}): Promise<Page> {
    const page = await openApp(h!, opts)
    await page.evaluate(() => {
      const now = Date.now()
      const stub = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
      stub.chats['s-4'] = [
        {
          id: 'u-img',
          sessionId: 's-4',
          role: 'user',
          createdAt: now - 2,
          updatedAt: now - 2,
          status: 'done',
          text: 'a night sky'
        },
        {
          id: 'a-img',
          sessionId: 's-4',
          role: 'assistant',
          createdAt: now - 1,
          updatedAt: now - 1,
          status: 'done',
          text: '',
          replyTo: 'u-img',
          items: [{ type: 'image', key: 'k1', at: 0, status: 'done', assetId: 'img-8' }]
        }
      ]
    })
    await side(page).getByText('Isometric city block').first().click()
    await page.locator('[data-image-card="done"]').waitFor()
    return page
  }

  async function openRename(page: Page): Promise<void> {
    const card = page.locator('[data-image-card="done"]')
    await card.hover()
    await card.getByRole('button', { name: 'More actions' }).click()
    await page.locator('[data-image-menu]').getByRole('menuitem', { name: 'Rename…' }).click()
  }

  it('from a chat’s image card: the file gets the new name too', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await chatWithImage()
    try {
      await openRename(page)
      const dialog = page.locator('[data-rename-image-dialog]')
      const input = dialog.locator('[data-rename-input]')
      expect(await input.inputValue()).toBe('night sky')
      expect(await dialog.textContent()).toMatch(/file in your library folder gets the new name/)
      await input.fill('Starry night')
      await input.press('Enter')
      await expect.poll(() => toast(page)).toMatch(/Renamed: Starry night\.png/)
      expect(await calls(page, 'renameImage')).toEqual([['img-8', 'Starry night']])
      await expect.poll(() => dialog.count()).toBe(0)
      // The card has the new name the next time (it re-read the image).
      await openRename(page)
      expect(
        await page.locator('[data-rename-image-dialog] [data-rename-input]').inputValue()
      ).toBe('Starry night')
    } finally {
      await closePage(page)
    }
  })

  it('from a chat’s image card, a file open in another app: it says so and stays open', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await chatWithImage({ renameBusy: true })
    try {
      await openRename(page)
      const dialog = page.locator('[data-rename-image-dialog]')
      await dialog.locator('[data-rename-input]').fill('Other')
      await dialog.locator('[data-rename-save]').click()
      await expect.poll(() => toast(page)).toMatch(/open in another app.*Nothing was renamed/)
      expect(await dialog.count()).toBe(1)
      expect(await dialog.locator('[data-rename-input]').inputValue()).toBe('Other')
    } finally {
      await closePage(page)
    }
  })

  it('while it renames: Enter again starts nothing, and the dialog can’t be dismissed', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await chatWithImage({ renameHold: true })
    try {
      await openRename(page)
      const dialog = page.locator('[data-rename-image-dialog]')
      const input = dialog.locator('[data-rename-input]')
      await expect.poll(() => dialog.getAttribute('data-effect')).toBe('file')
      await input.fill('Starry night')
      await input.press('Enter')
      await input.press('Enter')
      await input.press('Enter')
      await expect.poll(() => dialog.getAttribute('aria-busy')).toBe('true')
      // Escape, a click outside, Cancel and the close button don't close it.
      await page.keyboard.press('Escape')
      await page.mouse.click(10, 400)
      expect(await dialog.count()).toBe(1)
      expect(await dialog.getByRole('button', { name: 'Cancel' }).isDisabled()).toBe(true)
      expect(await dialog.getByRole('button', { name: 'Close' }).count()).toBe(0)
      expect(await dialog.locator('[data-rename-save]').textContent()).toContain('Renaming…')
      await releaseRename(page)
      // Done: one rename, then the dialog closes.
      await expect.poll(() => dialog.count(), { timeout: 4000 }).toBe(0)
      expect(await calls(page, 'renameImage')).toEqual([['img-8', 'Starry night']])
      await expect.poll(() => toast(page)).toMatch(/Renamed: Starry night\.png/)
    } finally {
      await closePage(page)
    }
  })

  it('says first when only the name in the app changes, or that a missing file can’t be renamed', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    let page = await chatWithImage({ renameEffect: 'trash' })
    try {
      await openRename(page)
      const dialog = page.locator('[data-rename-image-dialog]')
      await expect
        .poll(() => dialog.textContent())
        .toMatch(/Only the name in the app changes: an image in the Trash uses the same file/)
      expect(await dialog.textContent()).not.toMatch(/gets the new name too/)
      expect(await dialog.locator('[data-rename-save]').isDisabled()).toBe(false)
    } finally {
      await closePage(page)
    }
    page = await chatWithImage({ renameEffect: 'missing' })
    try {
      await openRename(page)
      const dialog = page.locator('[data-rename-image-dialog]')
      await expect.poll(() => dialog.textContent()).toMatch(/can’t be renamed.*Locate…/)
      expect(await dialog.locator('[data-rename-save]').isDisabled()).toBe(true)
      await dialog.locator('[data-rename-input]').press('Enter')
      expect(await calls(page, 'renameImage')).toEqual([])
    } finally {
      await closePage(page)
    }
    // Waiting for the library: the file name comes from the pattern, maybe without this name.
    page = await chatWithImage({ renameEffect: 'pending' })
    try {
      await openRename(page)
      const dialog = page.locator('[data-rename-image-dialog]')
      await expect
        .poll(() => dialog.textContent())
        .toMatch(
          /named by your file name pattern \(with this name only if the pattern uses \{title\}\)/
        )
    } finally {
      await closePage(page)
    }
  })

  it('a check that fails says so (it doesn’t claim the file gets the name)', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await chatWithImage({ renameEffectError: 'The drive isn’t connected.' })
    try {
      await openRename(page)
      const dialog = page.locator('[data-rename-image-dialog]')
      await expect.poll(() => dialog.getAttribute('data-effect')).toBe('unknown')
      const text = await dialog.textContent()
      expect(text).toMatch(/Couldn’t check what renaming will do \(The drive isn’t connected\.\)/)
      expect(text).toMatch(/checks again and says whether its file got the new name/)
      expect(text).not.toMatch(/gets the new name too/)
      // You can still try: the rename checks again and reports what it did.
      expect(await dialog.locator('[data-rename-save]').isDisabled()).toBe(false)
    } finally {
      await closePage(page)
    }
  })

  it('closing and reopening the panel mid-rename: still read-only, nothing dropped; another image’s editor stays', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { renameHold: true })
    try {
      await side(page)
        .getByRole('button', { name: /^Gallery/ })
        .click()
      await page.locator('#gallery-cell-img-8').click()
      await page.keyboard.press('F2')
      const input = page.locator('[data-detail-panel="img-8"] [data-rename-input]')
      await input.fill('Starry night')
      await input.press('Enter')
      await expect.poll(() => input.getAttribute('aria-busy')).toBe('true')

      // Close the details, open them again, F2: the rename is still running.
      await page.getByRole('button', { name: 'Close details' }).click()
      await expect.poll(() => page.locator('[data-detail-panel]').count()).toBe(0)
      await page.keyboard.press('Enter')
      await page.keyboard.press('F2')
      await expect.poll(() => input.count()).toBe(1)
      expect(await input.inputValue()).toBe('Starry night')
      expect(await input.getAttribute('readonly')).not.toBeNull()
      await page.keyboard.type('Other')
      await page.keyboard.press('Enter')
      expect(await input.inputValue()).toBe('Starry night')

      // Another image's editor, opened meanwhile, isn't closed by the first rename finishing.
      await page.locator('#gallery-cell-img-1').click()
      await page.keyboard.press('F2')
      const other = page.locator('[data-detail-panel="img-1"] [data-rename-input]')
      await other.fill('Fox, later')
      await releaseRename(page)
      await expect
        .poll(() => calls(page, 'renameImage'), { timeout: 4000 })
        .toEqual([['img-8', 'Starry night']])
      await expect.poll(() => toast(page)).toMatch(/Renamed: Starry night\.png/)
      expect(await other.count()).toBe(1)
      expect(await other.inputValue()).toBe('Fox, later')
      expect(await other.getAttribute('readonly')).toBeNull()
      await other.press('Enter')
      await expect
        .poll(() => calls(page, 'renameImage'))
        .toEqual([
          ['img-8', 'Starry night'],
          ['img-1', 'Fox, later']
        ])
    } finally {
      await closePage(page)
    }
  })

  it('the gallery’s name field: read-only while it renames, so nothing typed is dropped', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { renameHold: true })
    try {
      await side(page)
        .getByRole('button', { name: /^Gallery/ })
        .click()
      await page.locator('#gallery-cell-img-8').click()
      await page.keyboard.press('F2')
      const input = page.locator('[data-detail-panel="img-8"] [data-rename-input]')
      await input.fill('Starry night')
      await input.press('Enter')
      await expect.poll(() => input.getAttribute('aria-busy')).toBe('true')
      expect(await input.getAttribute('readonly')).not.toBeNull()
      // Typing, Enter and Escape while it works change nothing.
      await page.keyboard.type(' 2')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Escape')
      expect(await input.inputValue()).toBe('Starry night')
      expect(await input.count()).toBe(1)
      await releaseRename(page)
      await expect
        .poll(() => page.locator('[data-detail-panel="img-8"] [data-detail-name]').textContent(), {
          timeout: 4000
        })
        .toBe('Starry night')
      expect(await calls(page, 'renameImage')).toEqual([['img-8', 'Starry night']])
    } finally {
      await closePage(page)
    }
  })

  it('from a gallery tile’s right-click menu (F2 still works)', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page)
        .getByRole('button', { name: /^Gallery/ })
        .click()
      const tile = page.locator('#gallery-cell-img-8')
      await tile.waitFor()
      await tile.click({ button: 'right' })
      const menu = page.locator('[data-tile-menu="img-8"]')
      await expect.poll(() => menu.count()).toBe(1)
      expect(await items(menu)).toEqual([
        'Show detailsEnter',
        'Open full size',
        'Rename…F2',
        'Export…E',
        'Save for print…',
        'Move to TrashDelete'
      ])
      // Right-clicking a tile selects it (alone).
      expect(await tile.getAttribute('aria-selected')).toBe('true')
      await menu.getByRole('menuitem', { name: /Rename/ }).click()
      const input = page.locator('[data-detail-panel="img-8"] [data-rename-input]')
      await expect.poll(() => focused(input)).toBe(true)
      await input.fill('Starry night')
      await input.press('Enter')
      await expect.poll(() => toast(page)).toMatch(/Renamed: Starry night\.png/)
      expect(await calls(page, 'renameImage')).toEqual([['img-8', 'Starry night']])
      await expect
        .poll(() => page.locator('[data-detail-panel="img-8"] [data-detail-name]').textContent())
        .toBe('Starry night')

      // Right-click on the grid's empty space: no menu.
      await page.keyboard.press('Escape')
      const grid = page.locator('[data-gallery-grid]')
      const box = (await grid.boundingBox())!
      await page.mouse.click(box.x + box.width - 10, box.y + box.height - 10, { button: 'right' })
      expect(await page.locator('[data-tile-menu]').count()).toBe(0)

      // Shift+F10 on the grid: the focused tile's menu.
      await grid.focus()
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('Shift+F10')
      await expect.poll(() => page.locator('[data-tile-menu]').count()).toBe(1)
      expect(await page.locator('[data-tile-menu]').getAttribute('data-tile-menu')).toBe(
        (await grid.getAttribute('aria-activedescendant'))!.replace('gallery-cell-', '')
      )
    } finally {
      await closePage(page)
    }
  })
})

describe('the ? sheet', () => {
  it('lists the rename shortcuts', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('?')
      const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
      await expect.poll(() => sheet.count()).toBe(1)
      const text = await sheet.textContent()
      expect(text).toContain('Renaming')
      expect(text).toContain('Rename the chat or project focused in the sidebar')
      expect(text).toContain('Rename the chat you’re in')
      expect(text).toContain('A chat’s, project’s or image’s menu: Rename and more')
      expect(text).toContain('Rename the image focused in the gallery (the file too)')
      expect(text).toContain('Rename (the file too)')
      // The plus key shows as one key, not as an empty pair around a separator.
      const zoomIn = sheet
        .locator('div', { hasText: /^Zoom in/ })
        .last()
        .locator('kbd')
      expect(await zoomIn.allTextContents()).toEqual(['+'])
    } finally {
      await closePage(page)
    }
  })
})
