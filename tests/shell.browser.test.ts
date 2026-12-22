// Browser test: the app shell — sidebar, command palette, Back / Forward
// (keyboard), collapsing and resizing the sidebar, the shortcuts sheet, and
// the first-run setup.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined

beforeAll(async () => {
  h = await startApp('shell-browser')
})
afterAll(async () => {
  await stopApp(h)
})

const heading = (page: Page) => page.locator('main h1').first()

describe('app shell', () => {
  it('shows projects, pinned and recent chats', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const side = page.locator('[data-main-sidebar]')
      await expect.poll(() => side.getByText('Brand kit').count()).toBe(1)
      await expect
        .poll(() =>
          side.locator('[data-sidebar-section="pinned"]').getByText('Isometric city block').count()
        )
        .toBe(1)
      await expect
        .poll(() =>
          side.locator('[data-sidebar-section="recent"]').getByText('Cozy reading nook').count()
        )
        .toBe(1)
      // Archived chats stay out of the sidebar's lists.
      expect(
        await side.locator('[data-sidebar-section="recent"]').getByText('Pixel art swords').count()
      ).toBe(0)
      // A project's chats show when it's expanded.
      await page.getByRole('button', { name: 'Expand Brand kit' }).click()
      await expect
        .poll(() =>
          side
            .locator('[data-project-sessions="p-brand"]')
            .getByText('Mascot: friendly fox')
            .count()
        )
        .toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('Back and Forward (Alt+← / Alt+→) go through the screens visited', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      await expect.poll(() => heading(page).textContent()).toBe('Cozy reading nook')
      await page
        .locator('[data-main-sidebar]')
        .getByRole('button', { name: /^Trash/ })
        .click()
      await expect.poll(() => heading(page).textContent()).toBe('Trash')
      await page.keyboard.press('Alt+ArrowLeft')
      await expect.poll(() => heading(page).textContent()).toBe('Cozy reading nook')
      await page.keyboard.press('Alt+ArrowLeft')
      await expect.poll(() => page.locator('[data-home]').count()).toBe(1)
      await page.keyboard.press('Alt+ArrowRight')
      await expect.poll(() => heading(page).textContent()).toBe('Cozy reading nook')
      // The title bar's Back says where it leads.
      expect(
        await page
          .getByRole('button', { name: 'Back', exact: true })
          .getAttribute('data-nav-target')
      ).toBe('Home')
    } finally {
      await closePage(page)
    }
  })

  it('the command palette jumps to screens, chats and settings', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('Control+k')
      await page.keyboard.type('Isometric')
      await page.keyboard.press('Enter')
      await expect.poll(() => heading(page).textContent()).toBe('Isometric city block')
      await page.keyboard.press('Control+k')
      await page.getByRole('option', { name: /Open a setting/ }).click()
      await page.keyboard.type('Reasoning effort')
      await page.keyboard.press('Enter')
      await expect
        .poll(() => page.locator('[data-setting-id="chat.effort"][data-highlighted]').count())
        .toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('a palette hit in a message opens the chat at that message (Phase 8, A9)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      // A long chat: the message is far above what shows when it opens.
      await page.evaluate(() => {
        const st = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
        st.chats['s-2'] = Array.from({ length: 80 }, (_, i) => ({
          id: `m-long-${i}`,
          sessionId: 's-2',
          role: i % 2 ? 'assistant' : 'user',
          createdAt: i,
          updatedAt: i,
          status: 'done',
          text:
            i === 3
              ? 'A zebra lighthouse at dawn'
              : `Message ${i}

with some text

and more`,
          ...(i % 2 ? { replyTo: `m-long-${i - 1}`, items: [] } : {})
        }))
      })
      await page.keyboard.press('Control+k')
      await page.keyboard.type('zebra lighthouse')
      await page.locator('[data-message-hits] [role="option"]').first().click()
      const target = page.locator('[data-message-id="m-long-3"]')
      await target.waitFor({ timeout: 10_000 })
      await expect.poll(() => target.getAttribute('data-highlight')).toBe('true')
      expect(await target.isVisible()).toBe(true)
    } finally {
      await closePage(page)
    }
  })

  it('the palette has the open chat’s own actions, Empty the Trash…, and the sidebar opens it to search chats (Phase 8, A8/A10)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const calls = async (name: string): Promise<unknown[][]> =>
        (
          await page.evaluate(
            () =>
              (globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } })
                .stub.calls
          )
        )
          .filter((c) => c.name === name)
          .map((c) => c.args)
      // Search chats, from the sidebar.
      await page.locator('[data-main-sidebar]').getByText('Search chats').click()
      await expect.poll(() => page.getByRole('dialog', { name: 'Command palette' }).count()).toBe(1)
      await page.keyboard.press('Escape')
      // The open chat's actions.
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      await page.keyboard.press('Control+k')
      const here = page.locator('[data-here-actions]')
      await expect.poll(() => here.getByRole('option').count()).toBe(6)
      for (const label of [
        'Rename',
        'Pin',
        'Archive',
        'Duplicate',
        'Move to project',
        'Move to Trash'
      ])
        expect(
          await here.getByRole('option', { name: new RegExp(`^${label}`) }).count(),
          label
        ).toBe(1)
      await here.getByRole('option', { name: /^Pin/ }).click()
      await expect.poll(async () => (await calls('pinSession')).at(-1)).toEqual(['s-3', true])
      // Rename: the chat's title becomes editable.
      await page.keyboard.press('Control+k')
      await page.keyboard.type('rename')
      await here.getByRole('option', { name: /^Rename/ }).click()
      await expect.poll(() => page.locator('main header input').count()).toBe(1)
      await page.keyboard.press('Escape')
      // Empty the Trash…: the Trash and its own confirmation (nothing deleted yet).
      await page.keyboard.press('Control+k')
      await page.keyboard.type('empty the trash')
      await page.getByRole('option', { name: /Empty the Trash/ }).click()
      await expect
        .poll(() => page.getByRole('alertdialog').or(page.getByRole('dialog')).allTextContents())
        .toEqual(expect.arrayContaining([expect.stringMatching(/Empty the Trash\?/)]))
      expect(await calls('deleteForGood')).toEqual([])
    } finally {
      await closePage(page)
    }
  })

  it('Ctrl+B collapses the sidebar; its edge resizes it', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const slot = page.locator('[data-sidebar-slot]')
      const width = async () => (await slot.boundingBox())?.width ?? -1
      const start = await width()
      expect(start).toBeGreaterThan(200)
      const handle = page.locator('[data-sidebar-resize]')
      await handle.focus()
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowRight')
      await expect.poll(width).toBeGreaterThan(start + 20)
      await page
        .locator('main')
        .first()
        .click({ position: { x: 5, y: 5 } })
      await page.keyboard.press('Control+b')
      await expect.poll(width).toBe(0)
      await page.keyboard.press('Control+b')
      await expect.poll(width).toBeGreaterThan(200)
    } finally {
      await closePage(page)
    }
  })

  it('? opens the keyboard shortcuts', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('?')
      await expect
        .poll(() => page.getByRole('dialog', { name: 'Keyboard shortcuts' }).count())
        .toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('the shortcuts sheet fits the window: all of it at 1440x900, scrolling in a small one (1.12.1)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.keyboard.press('?')
      const sheet = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
      await sheet.waitFor()
      const list = sheet.locator('[data-shortcuts]')
      const rows = list.locator('[data-shortcut]')
      /** The rows and the sheet that aren't wholly in the window (and the list's visible part). */
      const outside = (): Promise<number> =>
        list.evaluate((el) => {
          const w = globalThis as unknown as { innerWidth: number; innerHeight: number }
          const inWindow = (r: ReturnType<typeof el.getBoundingClientRect>): boolean =>
            r.top >= 0 && r.left >= 0 && r.bottom <= w.innerHeight && r.right <= w.innerWidth
          const box = el.getBoundingClientRect()
          const all = [...el.querySelectorAll('[data-shortcut]')].map((x) =>
            x.getBoundingClientRect()
          )
          return [
            inWindow(el.closest('[role=dialog]')!.getBoundingClientRect()),
            ...all.map((r) => inWindow(r) && r.top >= box.top && r.bottom <= box.bottom + 1)
          ].filter((ok) => !ok).length
        })
      expect(await rows.count()).toBeGreaterThan(50)
      expect(await outside()).toBe(0)
      // A small window: the sheet stays in it, its close button too, and the last row is reached.
      await page.setViewportSize({ width: 900, height: 600 })
      await expect
        .poll(async () => {
          const box = (await sheet.boundingBox())!
          return box.y >= 0 && box.y + box.height <= 600
        })
        .toBe(true)
      expect(await outside()).toBeGreaterThan(0)
      await list.focus()
      await page.keyboard.press('End')
      await expect
        .poll(() => list.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1))
        .toBe(true)
      await sheet.getByRole('button', { name: 'Close' }).click()
      await expect.poll(() => sheet.count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })
})

describe('models refreshing at start', () => {
  it('the controls come back when the main process’s refresh ends', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { startRefreshing: true })
    try {
      await page.keyboard.press('Control+,')
      const button = page.locator('[data-test-connection]')
      await button.waitFor({ state: 'attached' })
      // Under way (the stub holds it until the test ends it, so this can't race).
      expect(await button.isDisabled()).toBe(true)
      await page.evaluate(() => {
        ;(
          globalThis as unknown as { stub: { endModelsRefresh: () => void } }
        ).stub.endModelsRefresh()
      })
      await expect.poll(() => button.isDisabled()).toBe(false)
    } finally {
      await closePage(page)
    }
  })
})

describe('models refreshing at start (race)', () => {
  it('an older snapshot from the first load never replaces the newer event', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { raceRefresh: true })
    type Race = { stub: { firstModelsHeld?: (() => void) | null; endModelsRefresh: () => void } }
    try {
      // The first answer was taken while it was refreshing, and is held.
      await page.waitForFunction(
        () => !!(globalThis as unknown as Race).stub.firstModelsHeld,
        undefined,
        {
          timeout: 0
        }
      )
      // The refresh ends (its event)...
      await page.evaluate(() => (globalThis as unknown as Race).stub.endModelsRefresh())
      await page.keyboard.press('Control+,')
      const button = page.locator('[data-test-connection]')
      await button.waitFor({ state: 'attached' })
      await expect.poll(() => button.isDisabled()).toBe(false)
      // ...and then the older first answer arrives.
      await page.evaluate(() => (globalThis as unknown as Race).stub.firstModelsHeld!())
      await page.waitForTimeout(500)
      expect(await button.isDisabled()).toBe(false)
    } finally {
      await closePage(page)
    }
  })
})

describe('first-run setup', () => {
  it('key, connection, defaults', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { noKey: true })
    try {
      await expect.poll(() => page.locator('[data-first-run]').count()).toBe(1)
      // The settings item warns until a key is added.
      expect(await page.locator('[data-main-sidebar]').getByLabel('Needs attention').count()).toBe(
        1
      )
      const input = page.locator('[data-key-input="api"]')
      await input.fill('not-a-key-at-all')
      await page.locator('[data-key-form="api"] button[type="submit"]').click()
      await expect.poll(() => page.locator('[data-key-error]').textContent()).toMatch(/sk-/)
      await input.fill('sk-fake-ok-browsertest1234')
      await page.locator('[data-key-form="api"] button[type="submit"]').click()
      // Saving the key tests the connection: steps 1 and 2 are done.
      await expect.poll(() => page.locator('[data-setup-step][data-done]').count()).toBe(2)
      // The key is never shown again, only its masked form.
      expect(await page.content()).not.toContain('browsertest1234')
      await page.locator('[data-finish-setup]').click()
      await expect.poll(() => page.locator('[data-home]').count()).toBe(1)
      const calls = await page.evaluate(() =>
        (globalThis as unknown as { stub: { calls: { name: string }[] } }).stub.calls.map(
          (c) => c.name
        )
      )
      expect(calls).toEqual(expect.arrayContaining(['setKey', 'testConnection', 'updateSettings']))
    } finally {
      await closePage(page)
    }
  })
})
