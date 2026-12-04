// Browser test (1.7.1) over the in-memory stub: each message's action icons
// are always shown (no hover), only the ones that apply, with a name and a
// tooltip, reachable from the keyboard, in light and dark. Regenerate is on a
// reply with exactly one finished image and opens that image's own dialog;
// race-free: its estimate waits in the stub until the test lets it through.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Locator, Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('message-actions-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Call = { name: string; args: unknown[] }
type Doc = {
  document: {
    documentElement: { classList: { contains(c: string): boolean } }
    activeElement: { getAttribute(n: string): string | null } | null
  }
}
type Stub = { stub: { calls: Call[]; estimateHold: (() => void)[] | null } }
const calls = (page: Page, name: string): Promise<Call[]> =>
  page.evaluate((n) => (globalThis as unknown as Stub).stub.calls.filter((c) => c.name === n), name)
const holdEstimates = (page: Page): Promise<void> =>
  page.evaluate(() => {
    ;(globalThis as unknown as Stub).stub.estimateHold = []
  })
const releaseEstimates = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const s = (globalThis as unknown as Stub).stub
    const waiting = s.estimateHold ?? []
    s.estimateHold = null
    for (const r of waiting) r()
  })

/** The names of a message's action icons, in order. */
const actions = (m: Locator): Promise<string[]> =>
  m
    .locator('[data-message-actions] button')
    .evaluateAll((bs) => bs.map((b) => b.getAttribute('aria-label') ?? ''))

/** Shown, and drawn in a colour other than the page's background (both themes). */
async function visible(button: Locator): Promise<void> {
  const look = await button.evaluate((el) => {
    const g = globalThis as unknown as {
      getComputedStyle(x: unknown): { opacity: string; color: string; backgroundColor: string }
      document: { body: unknown }
    }
    let opacity = 1
    for (let e: unknown = el; e; e = (e as { parentElement: unknown }).parentElement)
      opacity *= Number(g.getComputedStyle(e).opacity)
    return {
      opacity,
      color: g.getComputedStyle(el).color,
      page: g.getComputedStyle(g.document.body).backgroundColor
    }
  })
  expect(look.opacity).toBe(1)
  expect(look.color).not.toBe(look.page)
}

describe('message action icons', () => {
  for (const scheme of ['light', 'dark'] as const)
    it(`are always shown, only the ones that apply (${scheme})`, async ({ skip }) => {
      if (!h?.browser) return skip(unavailableReason)
      const page = await openApp(h, { oneImageReply: true })
      try {
        await page.emulateMedia({ colorScheme: scheme })
        await expect
          .poll(() =>
            page.evaluate(() =>
              (globalThis as unknown as Doc).document.documentElement.classList.contains('dark')
            )
          )
          .toBe(scheme === 'dark')
        await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
        const user = page.locator('[data-message-id="m-u1"]')
        const stopped = page.locator('[data-message-id="m-a1"]')
        const oneImage = page.locator('[data-message-id="m-a3"]')
        await expect.poll(() => actions(oneImage)).toEqual(['Copy', 'Regenerate', 'Branch'])
        expect(await actions(user)).toEqual(['Copy', 'Edit & resend'])
        // An interrupted reply: Copy and Branch (Retry stays in its status line).
        expect(await actions(stopped)).toEqual(['Copy', 'Branch'])
        // No hover anywhere: every icon is fully shown.
        await page.mouse.move(0, 0)
        for (const b of await page.locator('[data-message-actions] button').all()) await visible(b)
      } finally {
        await closePage(page)
      }
    })

  it('keyboard: Tab reaches each icon, its tooltip shows on focus, Enter runs it', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { oneImageReply: true })
    try {
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      const user = page.locator('[data-message-id="m-u1"]')
      const copy = user.getByRole('button', { name: 'Copy' })
      await copy.focus()
      await expect.poll(() => page.getByRole('tooltip').textContent()).toBe('Copy')
      await page.keyboard.press('Enter')
      await expect
        .poll(async () => (await calls(page, 'copyText')).at(-1)?.args)
        .toEqual(['A cozy reading nook by a rainy window'])
      await page.keyboard.press('Tab')
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (globalThis as unknown as Doc).document.activeElement?.getAttribute('aria-label') ??
              ''
          )
        )
        .toBe('Edit & resend')
      await expect.poll(() => page.getByRole('tooltip').textContent()).toMatch(/new chat/)
    } finally {
      await closePage(page)
    }
  })

  it('Regenerate opens the image’s own dialog with its estimate first; nothing runs until Run', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { oneImageReply: true })
    try {
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      await holdEstimates(page)
      await page
        .locator('[data-message-id="m-a3"]')
        .getByRole('button', { name: 'Regenerate' })
        .click()
      const dialog = page.getByRole('dialog')
      await dialog.waitFor()
      expect(await dialog.textContent()).toMatch(/Regenerate/)
      expect(await calls(page, 'runImageAction')).toHaveLength(0)
      await releaseEstimates(page)
      await expect.poll(() => dialog.textContent()).toMatch(/\$0\.02/)
      expect(await calls(page, 'runImageAction')).toHaveLength(0)
    } finally {
      await closePage(page)
    }
  })
})
