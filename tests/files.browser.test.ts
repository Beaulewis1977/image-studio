// Browser test: the Files page (Phase 12a) over the in-memory stub
// (tests/browser/stub-files.ts): no disk, no network. Race-free: the page's
// clock is held where the preview waits a moment before reading, and the
// stub holds a preview until the test lets it go. The empty state, browsing
// (kinds, hidden count, into a folder and up), sort and grid, search by name,
// every preview kind, attaching into a chat's composer (and a file changed
// since its preview), a folder removed while open, and the composer's
// "From your folders" button.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Locator, Page } from 'playwright'
import type { FilesStubState } from './browser/stub-files'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined

beforeAll(async () => {
  h = await startApp('files-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Stub = { files: FilesStubState; calls: { name: string; args: unknown[] }[] }

const ART = 'a1b2c3d4e5f60718'

const changeFiles = (page: Page, code: string): Promise<void> =>
  page.evaluate((c) => {
    const files = (globalThis as unknown as { stub: Stub }).stub.files
    new Function('files', c)(files)
  }, code)

const calls = async (page: Page, name: string): Promise<unknown[][]> =>
  (await page.evaluate(() => (globalThis as unknown as { stub: Stub }).stub.calls))
    .filter((c) => c.name === name)
    .map((c) => c.args)

const option = (page: Page, name: string) =>
  page.locator(`[data-files-list] [role="option"][data-file-name="${name}"]`)

async function openFilesPage(page: Page): Promise<void> {
  await page
    .locator('[data-main-sidebar]')
    .getByRole('button', { name: /^Files/ })
    .click()
  await page.locator('[data-files-view]').waitFor()
}

/** A choice in an open select menu (never the file list's own options). */
const menuOption = (page: Page, name: string) =>
  page.locator('[role="listbox"]:not([data-files-list])').getByRole('option', { name, exact: true })

describe('the Files page', () => {
  it('with no folder: says what it’s for, and Approve a folder… approves one', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openFilesPage(page)
      await page.locator('[data-files-empty]').waitFor()
      await changeFiles(
        page,
        `files.nextApprove = { name: 'Cards 2027', path: 'D:\\\\Cards 2027' }`
      )
      await page
        .locator('[data-files-empty]')
        .getByRole('button', { name: 'Approve a folder…' })
        .click()
      await page.locator('[data-rail-folder]').waitFor()
      await page.locator('[data-files-none]').getByText('This folder is empty.').waitFor()
    } finally {
      await closePage(page)
    }
  })

  it('browses a folder: kinds, what’s hidden, into a folder and back up', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await changeFiles(page, 'files.hidden = 2')
      await openFilesPage(page)
      await option(page, 'fox.png').waitFor()
      expect(await option(page, 'Shared').getAttribute('data-file-kind')).toBe('link')
      expect(await option(page, 'Old cards.lnk').getAttribute('data-file-kind')).toBe('shortcut')
      expect(await page.locator('[data-files-hidden]').textContent()).toContain('2 items hidden')
      // Folders first, then by name.
      const names = await page
        .locator('[data-files-list] [role="option"]')
        .evaluateAll((els) => els.map((e) => e.getAttribute('data-file-name')))
      expect(names[0]).toBe('Cards')
      await option(page, 'Cards').dblclick()
      await option(page, 'card-1.png').waitFor()
      expect(await page.getByRole('navigation', { name: 'Where you are' }).textContent()).toBe(
        'ArtCards'
      )
      await page.locator('[data-files-list]').press('Backspace')
      await option(page, 'fox.png').waitFor()
      expect(await option(page, 'Cards').getAttribute('aria-selected')).toBe('true')
      expect(await calls(page, 'listFolder')).toContainEqual([ART, ['Cards']])
    } finally {
      await closePage(page)
    }
  })

  it('sorts, shows a grid, and never asks a thumbnail of an online-only file', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await openFilesPage(page)
      await option(page, 'fox.png').waitFor()
      await page.getByRole('combobox', { name: 'Sort by' }).click()
      await menuOption(page, 'Largest').click()
      const order = () =>
        page
          .locator('[data-files-list] [role="option"]')
          .evaluateAll((els) => els.map((e) => e.getAttribute('data-file-name')))
      await expect.poll(async () => (await order()).slice(0, 2)).toEqual(['Cards', 'big 8k.png'])
      await page.getByRole('radio', { name: 'Grid' }).click()
      await page.locator('[data-files-list="grid"]').waitFor()
      await expect.poll(() => page.locator('[data-files-list] [data-file-thumb]').count()).toBe(2)
      const thumbs = (await calls(page, 'fileThumb')).map((a) => (a[1] as string[]).at(-1))
      expect(thumbs).not.toContain('cloud photo.jpg')
    } finally {
      await closePage(page)
    }
  })

  it('a narrow window keeps the names: Type goes first, then Modified; Size and search stay', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await page.setViewportSize({ width: 1024, height: 820 })
      await openFilesPage(page)
      await option(page, 'fox.png').waitFor()
      const width = async (l: Locator) => (await l.boundingBox())?.width ?? 0
      const fox = option(page, 'fox.png')
      // The name and the search box keep at least 160 px (they were squeezed to nothing).
      expect(await width(fox.getByText('fox.png', { exact: true }))).toBeGreaterThanOrEqual(160)
      expect(
        await width(page.getByRole('textbox', { name: 'Search names' }))
      ).toBeGreaterThanOrEqual(160)
      expect(await fox.locator('[data-col="size"]').count()).toBe(1)
      expect(await fox.locator('[data-col="type"], [data-col="modified"]').count()).toBe(0)
      // Wider: Modified comes back first, then Type.
      await page.setViewportSize({ width: 1280, height: 820 })
      await expect.poll(() => fox.locator('[data-col="modified"]').count()).toBe(1)
      expect(await fox.locator('[data-col="type"]').count()).toBe(0)
      await page.setViewportSize({ width: 1600, height: 820 })
      await expect.poll(() => fox.locator('[data-col="type"]').count()).toBe(1)
      expect(await width(fox.getByText('fox.png', { exact: true }))).toBeGreaterThanOrEqual(160)
    } finally {
      await closePage(page)
    }
  })

  it('searches names here and below, and Esc brings the folder back', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await page.clock.install()
      await openFilesPage(page)
      await option(page, 'fox.png').waitFor()
      await page.locator('[data-files-search]').fill('card')
      // A moment after typing stops.
      expect(await calls(page, 'searchFiles')).toEqual([])
      await page.clock.runFor(250)
      await option(page, 'card-1.png').waitFor()
      expect(await option(page, 'card-1.png').getAttribute('title')).toContain('Cards › card-1.png')
      expect(await option(page, 'fox.png').count()).toBe(0)
      await page.locator('[data-files-search]').press('Escape')
      await option(page, 'fox.png').waitFor()
    } finally {
      await closePage(page)
    }
  })

  it('previews each kind, reading only the file that stays selected', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await page.clock.install()
      await openFilesPage(page)
      const pane = page.getByRole('complementary', { name: 'Preview' })
      await option(page, 'fox.png').click()
      await pane.locator('[data-preview="loading"]').waitFor()
      expect(await calls(page, 'previewFile')).toEqual([])
      await page.clock.runFor(250)
      await pane.locator('[data-preview="image"] [data-preview-image]').waitFor()
      expect(await pane.getByRole('button', { name: /Attach as the image to edit/ }).count()).toBe(
        1
      )
      // Two steps up quickly: only the one it stops on is read.
      await page.locator('[data-files-list]').press('ArrowUp')
      await page.locator('[data-files-list]').press('ArrowUp')
      await page.clock.runFor(250)
      await pane.locator('[data-preview="large"] [data-preview-large]').waitFor()
      expect((await calls(page, 'previewFile')).map((a) => (a[1] as string[]).at(-1))).toEqual([
        'fox.png',
        'big 8k.png'
      ])
      // Its picture came with the preview (the same read), not from a thumbnail.
      expect(await calls(page, 'fileThumb')).not.toContainEqual([ART, ['big 8k.png'], 512, false])
      // Online-only: read only when asked.
      await option(page, 'cloud photo.jpg').click()
      await page.clock.runFor(250)
      await pane.locator('[data-preview-online]').waitFor()
      await pane.getByRole('button', { name: 'Load preview' }).click()
      await page.clock.runFor(250)
      await pane.locator('[data-preview="image"]').waitFor()
      expect((await calls(page, 'previewFile')).at(-1)).toEqual([ART, ['cloud photo.jpg'], true])
      await option(page, 'notes.md').click()
      await page.clock.runFor(250)
      expect(await pane.locator('[data-preview-text]').textContent()).toContain('# Card ideas')
      expect(await pane.getByRole('button', { name: /Attach as a file/ }).count()).toBe(1)
      await option(page, 'readme.heic').click()
      await page.clock.runFor(250)
      expect(await pane.locator('[data-preview-none]').textContent()).toBe(
        'No preview for this kind of file.'
      )
      expect(await pane.getByRole('button', { name: /Attach/ }).count()).toBe(0)
      // A link: never read, never attached.
      const before = (await calls(page, 'previewFile')).length
      await option(page, 'Shared').click()
      await page.clock.runFor(250)
      expect(await pane.locator('[data-preview="link"]').textContent()).toContain(
        'Links, junctions and mount points aren’t followed.'
      )
      expect(await calls(page, 'previewFile')).toHaveLength(before)
    } finally {
      await closePage(page)
    }
  })

  it('attaches into the chosen chat’s composer, with the preview’s SHA-256', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await page.clock.install()
      await openFilesPage(page)
      await page.locator('[data-attach-to]').click()
      await menuOption(page, 'Cozy reading nook').click()
      await option(page, 'fox.png').click()
      await page.clock.runFor(250)
      const pane = page.getByRole('complementary', { name: 'Preview' })
      await pane.getByRole('button', { name: /Attach as the image to edit/ }).click()
      await page.getByText('Added to Cozy reading nook').waitFor()
      await option(page, 'notes.md').click()
      await page.clock.runFor(250)
      await pane.getByRole('button', { name: /Attach as a file/ }).click()
      const [first, second] = await calls(page, 'attachFromFolder')
      expect(first.slice(0, 2)).toEqual([ART, ['fox.png']])
      expect(first[2]).toMatch(/^[0-9a-f]{64}$/)
      expect(second.slice(0, 2)).toEqual([ART, ['notes.md']])
      // Open the chat: both are in its composer.
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      await page.locator('[data-attachment-tray] [data-tray-item]').waitFor()
      await page.locator('[data-file-chip]').waitFor()
      expect(await page.locator('[data-file-chip]').textContent()).toContain('notes.md')
    } finally {
      await closePage(page)
    }
  })

  it('a large image’s Attach waits until its preview picture has shown', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await page.clock.install()
      await openFilesPage(page)
      const pane = page.getByRole('complementary', { name: 'Preview' })
      const toEdit = pane.getByRole('button', { name: /Attach as the image to edit/ })
      const asRef = pane.getByRole('button', { name: /Attach as a reference/ })
      // A picture that never shows: nothing can be attached.
      await changeFiles(page, 'files.brokenLargePicture = true')
      await option(page, 'big 8k.png').click()
      await page.clock.runFor(250)
      await pane.locator('[data-preview="large"]').waitFor()
      await pane.getByText('no smaller preview could be made', { exact: false }).waitFor()
      expect(await toEdit.isDisabled()).toBe(true)
      expect(await asRef.isDisabled()).toBe(true)
      // One that shows: Attach once it has.
      await changeFiles(page, 'files.brokenLargePicture = false')
      await option(page, 'fox.png').click()
      await page.clock.runFor(250)
      await pane.locator('[data-preview="image"]').waitFor()
      await option(page, 'big 8k.png').click()
      await page.clock.runFor(250)
      await pane.locator('[data-preview="large"] [data-preview-image]').waitFor()
      await expect.poll(() => toEdit.isEnabled()).toBe(true)
      expect(await asRef.isEnabled()).toBe(true)
      expect(await calls(page, 'attachFromFolder')).toEqual([])
    } finally {
      await closePage(page)
    }
  })

  it('a text file or PDF past a message’s 10 files isn’t copied in', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await page.clock.install()
      await openFilesPage(page)
      const pane = page.getByRole('complementary', { name: 'Preview' })
      await option(page, 'notes.md').click()
      await page.clock.runFor(250)
      await pane.locator('[data-preview="text"]').waitFor()
      // Ten into a new chat (Home's composer isn't shown: they wait for it).
      const asFile = pane.getByRole('button', { name: /Attach as a file/ })
      for (let i = 1; i <= 10; i++) {
        await asFile.click()
        await expect.poll(async () => (await calls(page, 'attachFromFolder')).length).toBe(i)
        await expect.poll(() => asFile.isEnabled()).toBe(true)
      }
      // The eleventh: refused before it's copied in.
      await asFile.click()
      await page.getByText('This message already has 10 files (the most).').waitFor()
      expect(await calls(page, 'attachFromFolder')).toHaveLength(10)
    } finally {
      await closePage(page)
    }
  })

  it('a file changed since its preview isn’t attached, and is read again', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await page.clock.install()
      await openFilesPage(page)
      await option(page, 'fox.png').click()
      await page.clock.runFor(250)
      const pane = page.getByRole('complementary', { name: 'Preview' })
      await pane.locator('[data-preview="image"]').waitFor()
      await changeFiles(page, 'files.changed = true')
      await pane.getByRole('button', { name: /Attach as a reference/ }).click()
      await page.getByText('This file changed since its preview: look at it again.').waitFor()
      await page.clock.runFor(250)
      await expect.poll(async () => (await calls(page, 'previewFile')).length).toBe(2)
    } finally {
      await closePage(page)
    }
  })

  it('a folder removed while it’s open: says so, and a preview on its way isn’t shown', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await page.clock.install()
      await openFilesPage(page)
      await changeFiles(page, 'files.previewHold = []')
      await option(page, 'fox.png').click()
      await page.clock.runFor(250)
      await expect.poll(async () => (await calls(page, 'previewFile')).length).toBe(1)
      // Removed (in Settings, say), and the window comes back to the page.
      await changeFiles(page, 'files.folders.shift()')
      await page.evaluate(() =>
        (globalThis as unknown as EventTarget).dispatchEvent(new Event('focus'))
      )
      await page
        .locator('[data-files-problem]')
        .getByText('That folder isn’t approved any more.')
        .waitFor()
      await changeFiles(
        page,
        'for (const r of files.previewHold.splice(0)) r(); files.previewHold = null'
      )
      expect(await page.locator('[data-files-list]').count()).toBe(0)
      expect(await page.locator('[data-preview-image]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('the composer’s From your folders opens Files for that chat (only with a folder)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const none = await openApp(h)
    try {
      await none.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      await none.getByRole('textbox', { name: 'Message' }).waitFor()
      expect(await none.locator('[data-from-folders]').count()).toBe(0)
    } finally {
      await closePage(none)
    }
    const page = await openApp(h, { fileFolders: true })
    try {
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      await page.locator('[data-from-folders]').click()
      await page.locator('[data-files-view]').waitFor()
      expect(await page.locator('[data-attach-to]').textContent()).toContain('Cozy reading nook')
    } finally {
      await closePage(page)
    }
  })

  it('From your folders in a chat outside the recent list still attaches to that chat', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      // An archived chat (never among the recent ones), opened from the palette.
      await page.keyboard.press('Control+k')
      await page.keyboard.type('Pixel art swords')
      await page.keyboard.press('Enter')
      await page.locator('[data-from-folders]').click()
      await page.locator('[data-files-view]').waitFor()
      expect(await page.locator('[data-attach-to]').textContent()).toContain('Pixel art swords')
      // It's in the list too (with the recent ones).
      await page.locator('[data-attach-to]').click()
      await menuOption(page, 'Pixel art swords').waitFor()
      expect(await menuOption(page, 'Cozy reading nook').count()).toBe(1)
      // Another chat picked: the one that opened Files stays a choice, and can be picked again.
      await menuOption(page, 'Cozy reading nook').click()
      expect(await page.locator('[data-attach-to]').textContent()).toContain('Cozy reading nook')
      await page.locator('[data-attach-to]').click()
      await menuOption(page, 'Pixel art swords').click()
      expect(await page.locator('[data-attach-to]').textContent()).toContain('Pixel art swords')
    } finally {
      await closePage(page)
    }
  })
})
