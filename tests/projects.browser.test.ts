// Browser test: projects (Phase 5). + next to Projects makes one and renames
// it in place; its page saves the description, instructions, color and
// defaults; a chat dragged onto a project moves there (and onto Recent, out
// of it); a project dragged onto another goes before it; the chat header's
// chip opens the project; Move to project… picks one. The stub API only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('projects-browser')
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

const side = (page: Page) => page.locator('[data-main-sidebar]')

/** An HTML5 drag from one element to another (Playwright's dragTo, with a shared DataTransfer). */
async function drag(page: Page, from: string, to: string): Promise<void> {
  // A string, run in the page (this file is type-checked without the DOM's types).
  await page.evaluate(`(() => {
    const src = document.querySelector(${JSON.stringify(from)})
    const dst = document.querySelector(${JSON.stringify(to)})
    const dt = new DataTransfer()
    const ev = (type, init) => new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, ...init })
    src.dispatchEvent(ev('dragstart'))
    dst.dispatchEvent(ev('dragover'))
    dst.dispatchEvent(ev('drop'))
    src.dispatchEvent(ev('dragend'))
  })()`)
}

describe('projects', () => {
  it('+ makes a project, opens its page and renames it in the sidebar', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'New project' }).click()
      await expect.poll(() => calls(page, 'createProject')).toEqual([['New project', undefined]])
      const input = side(page).locator('[data-sidebar-rename]')
      await input.waitFor()
      expect(await input.inputValue()).toBe('New project')
      await input.fill('Product shots')
      await input.press('Enter')
      await expect
        .poll(async () => (await calls(page, 'renameProject')).at(-1)?.[1])
        .toBe('Product shots')
      expect(await page.getByRole('main', { name: 'Project' }).isVisible()).toBe(true)
    } finally {
      await closePage(page)
    }
  })

  it('the page saves description, instructions, color and a default', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page)
        .getByRole('button', { name: /^Brand kit/ })
        .click()
      const main = page.getByRole('main', { name: 'Project' })
      await main.waitFor()
      await main.getByLabel('Project instructions').fill('The fox wears green.')
      await main.getByLabel('Description').click() // leaving the box saves it
      await expect
        .poll(async () => (await calls(page, 'updateProject')).map((c) => c[1]))
        .toContainEqual({ instructions: 'The fox wears green.' })
      await main.getByRole('radio', { name: 'emerald' }).click()
      await expect
        .poll(async () => (await calls(page, 'updateProject')).map((c) => c[1]))
        .toContainEqual({ color: 'emerald' })
      const mode = main.locator('[data-project-default="Mode"]')
      expect(await mode.textContent()).toContain('Global default')
      await mode.getByRole('radio', { name: 'Direct' }).click()
      await expect
        .poll(async () => (await calls(page, 'updateProject')).map((c) => c[1]))
        .toContainEqual({ defaults: { mode: 'direct' } })
      await expect.poll(() => mode.textContent()).toContain('Use the global default')
    } finally {
      await closePage(page)
    }
  })

  it('drag a chat onto a project (and onto Recent to take it out); drag a project to reorder', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await drag(page, '[data-sidebar-row="recent:s-3"]', '[data-project-drop="p-book"]')
      await expect.poll(() => calls(page, 'moveSession')).toEqual([['s-3', 'p-book']])
      await expect
        .poll(() => page.locator('[data-sonner-toast]').first().textContent())
        .toContain('Moved to “Picture book”')
      // s-1 is in Brand kit: dropped on Recent it leaves the project.
      await side(page).getByRole('button', { name: 'Expand Brand kit' }).click()
      await drag(page, '[data-sidebar-row="in-p-brand:s-1"]', '[data-recent-drop]')
      await expect
        .poll(async () => (await calls(page, 'moveSession')).at(-1))
        .toEqual(['s-1', null])
      // Picture book onto Brand kit: it goes before it (both unpinned after a pin change is not needed:
      // Brand kit is pinned, so the order is only among the unpinned).
      await drag(page, '[data-project-drop="p-book"]', '[data-project-drop="p-brand"]')
      await expect.poll(() => calls(page, 'reorderProjects')).toEqual([[['p-book', 'p-brand']]])
    } finally {
      await closePage(page)
    }
  })

  it('the chat header’s chip opens the project; Move to project… picks another', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Expand Brand kit' }).click()
      await side(page).locator('[data-sidebar-row="in-p-brand:s-1"] [data-row-main]').click()
      await page.locator('[data-project-chip]').first().click()
      await page.getByRole('main', { name: 'Project' }).waitFor()
      await side(page).locator('[data-sidebar-row="in-p-brand:s-1"] [data-row-main]').click()
      await page.getByRole('button', { name: 'Move to another project' }).click()
      const dialog = page.locator('[data-project-chooser]')
      await dialog.getByRole('button', { name: /Picture book/ }).click()
      await expect
        .poll(async () => (await calls(page, 'moveSession')).at(-1))
        .toEqual(['s-1', 'p-book'])
    } finally {
      await closePage(page)
    }
  })

  it('moving the open chat swaps the old project’s “always” images for the new one’s', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(`(async () => {
        await window.studio.updateProject('p-brand', { references: [{ assetId: 'gen-1', use: 'always' }] })
        await window.studio.updateProject('p-book', { references: [{ assetId: 'gen-2', use: 'always' }] })
      })()`)
      // A chat no other test here moves (the stub's data is shared by this file's tests).
      await side(page).getByText('Isometric city block').first().click()
      const tray = (name: string) => page.locator(`[data-composer] img[alt="${name}"]`)
      const moveTo = async (name: RegExp) => {
        const arrow = page.getByRole('button', { name: 'Move to another project' })
        if (await arrow.count()) await arrow.click()
        else await page.locator('[data-project-chip]').click()
        await page.locator('[data-project-chooser]').getByRole('button', { name }).click()
        // The chooser has closed before anything else is clicked.
        await expect.poll(() => page.locator('[data-project-chooser]').count()).toBe(0)
      }
      await moveTo(/Brand kit/)
      await expect.poll(() => tray('A red fox').count()).toBe(1)
      await moveTo(/Picture book/)
      await expect.poll(() => tray('A red fox at night').count()).toBe(1)
      expect(await tray('A red fox').count()).toBe(0)
      // And back: Brand kit's image again, Picture book's gone.
      await moveTo(/Brand kit/)
      await expect.poll(() => tray('A red fox').count()).toBe(1)
      expect(await tray('A red fox at night').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })
})
