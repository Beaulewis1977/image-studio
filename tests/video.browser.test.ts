// Browser test (Phase 9b): Settings → Video & animation → Google video (the
// length, resolution and aspect ratio the composer starts with, and what
// Google keeps), the video budget in Billing & budget, and a clip's card
// while Google makes it (how long it's been, Stop). Stub API only: no key,
// no network. Each step waits for what the page shows (no timers).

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
  h = await startApp('video-browser')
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

describe('Google video', () => {
  it('Settings: the video options are saved; what Google keeps is said; the video budget is there', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      const block = page.locator('[data-google-video]')
      await block.waitFor()
      await expect.poll(() => block.locator('[data-video-notes]').textContent()).toMatch(/SynthID/)
      expect(await block.textContent()).toMatch(/store: false/)
      expect(await block.textContent()).toMatch(
        /abuse monitoring still keeps prompts and responses for 55 days/
      )
      expect(await block.textContent()).not.toMatch(/keeps nothing/)
      expect(await block.textContent()).not.toMatch(/Logs retention/)
      // From the real-data check: a 3 s clip timed at each, longer lengths estimated from it.
      const upscaled = await block.locator('[data-video-upscaled]').textContent()
      expect(upscaled).toMatch(
        /A real 3 s clip was timed at each; longer lengths are estimated from it, so they’re offered up to 12 s at 1080p and 4 s at 4K\./
      )
      expect(upscaled).not.toMatch(/sends nothing until/)
      await block.getByRole('radio', { name: '360p' }).click()
      await expect
        .poll(async () => {
          const last = (await calls(page, 'updateSettings')).at(-1)?.[0] as
            { generation?: { video?: { resolution?: string } } } | undefined
          return last?.generation?.video?.resolution
        })
        .toBe('360p')
      await page.locator('[data-video-budget]').waitFor()
      expect(await page.locator('[data-video-budget]').textContent()).toMatch(/Video budget/)
    } finally {
      await closePage(page)
    }
  })

  it('Settings: 1080p reads “upscaled by Google”, and only its allowed lengths are offered (1.10.1)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      const block = page.locator('[data-google-video]')
      await block.waitFor()
      expect(await block.locator('[data-video-upscaled]').textContent()).toMatch(
        /1080p and 4K are made with an upscaling step at Google/
      )
      // 720p: every length, no note.
      await block.getByRole('radio', { name: '720p' }).click()
      await block.locator('[data-video-options]').waitFor()
      expect(await block.locator('[data-video-longest]').count()).toBe(0)
      await block.getByRole('radio', { name: '1080p (upscaled by Google)' }).click()
      await expect
        .poll(async () => {
          const last = (await calls(page, 'updateSettings')).at(-1)?.[0] as
            { generation?: { video?: { resolution?: string } } } | undefined
          return last?.generation?.video?.resolution
        })
        .toBe('1080p')
      await block.locator('[data-video-longest]').waitFor()
      expect(await block.locator('[data-video-longest]').textContent()).toMatch(
        /At 1080p \(upscaled by Google\), up to 12 s/
      )
      await block.getByRole('combobox', { name: 'Video length' }).click()
      // The open list's options only (Settings has native selects elsewhere).
      const items = page.getByRole('listbox').getByRole('option')
      await items.first().waitFor()
      expect(await items.allTextContents()).toEqual(
        Array.from({ length: 10 }, (_, i) => `${i + 3} s`)
      )
      await page.keyboard.press('Escape')
      // 4K (sent as `4k`): the same label and the same rule.
      await items.first().waitFor({ state: 'detached' })
      await block.getByRole('radio', { name: '4K (upscaled by Google)' }).click()
      await expect
        .poll(async () => {
          const last = (await calls(page, 'updateSettings')).at(-1)?.[0] as
            { generation?: { video?: { resolution?: string } } } | undefined
          return last?.generation?.video?.resolution
        })
        .toBe('4k')
      await expect
        .poll(() => block.locator('[data-video-longest]').textContent())
        .toMatch(/At 4K \(upscaled by Google\), up to 4 s/)
      // A longer length saved before (5 s) shows as 4 s, and only 3 s and 4 s are offered.
      expect(await block.getByRole('combobox', { name: 'Video length' }).textContent()).toBe('4 s')
      await block.getByRole('combobox', { name: 'Video length' }).click()
      await items.first().waitFor()
      expect(await items.allTextContents()).toEqual(['3 s', '4 s'])
      await page.keyboard.press('Escape')
    } finally {
      await closePage(page)
    }
  })

  it('a clip’s card while Google makes it: how long it’s been, and Stop (it’s still checked)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { clipCard: true })
    try {
      await side(page).getByText('Cozy reading nook').click()
      const card = page.locator('[data-tool-card="running"]')
      await card.waitFor()
      await expect
        .poll(() => card.locator('[data-elapsed]').textContent())
        .toMatch(/^[1-9]\d*:\d\d$/)
      expect(await card.textContent()).toMatch(/Making the video/)
      await card.getByRole('button', { name: 'Stop this video' }).click()
      await expect
        .poll(async () => (await calls(page, 'stopClip')).at(-1))
        .toEqual(['s-3', 'm-a2', 'fc9'])
      await expect
        .poll(() => page.locator('[data-tool-card]').first().textContent())
        .toMatch(/Stopped/)
    } finally {
      await closePage(page)
    }
  })
})
