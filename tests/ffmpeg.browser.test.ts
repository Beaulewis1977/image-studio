// Browser test (Phase 7): Settings → Video & animation → ffmpeg over the
// in-memory stub (nothing is downloaded). "Get ffmpeg…" says exactly what
// will be downloaded and asks first; Remove asks first.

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
  h = await startApp('ffmpeg-browser')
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

describe('ffmpeg in Settings', () => {
  it('Get ffmpeg… shows host, size, SHA-256 and license, and downloads only after OK', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('Control+,')
      await settingsArrived(page)
      const row = page.locator('[data-setting-id="video.ffmpeg"]')
      await row.scrollIntoViewIfNeeded()
      await expect.poll(() => row.locator('[data-ffmpeg]').getAttribute('data-ffmpeg')).toBe('none')
      expect(await row.textContent()).toMatch(/Conversions run on this PC and are free/)
      await row.getByRole('button', { name: 'Get ffmpeg…' }).click()
      const dialog = page.getByRole('alertdialog')
      const text = await dialog.locator('[data-ffmpeg-confirm]').textContent()
      expect(text).toMatch(/github\.com, redirected to release-assets\.githubusercontent\.com/)
      expect(text).toMatch(/73\.0 MB/)
      expect(text).toContain('e907b01fa4783913151237e37df2a10fa97d99a1598a021bf59d4ae62ffed4c0')
      expect(text).toMatch(/LGPL-3\.0-or-later/)
      // Cancel: nothing is downloaded.
      await dialog.getByRole('button', { name: 'Cancel' }).click()
      expect(await calls(page, 'ffmpegInstall')).toHaveLength(0)
      await row.getByRole('button', { name: 'Get ffmpeg…' }).click()
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: /^Download/ })
        .click()
      await expect
        .poll(() => row.locator('[data-ffmpeg]').getAttribute('data-ffmpeg'))
        .toBe('ready')
      expect(await calls(page, 'ffmpegInstall')).toHaveLength(1)
      expect(await row.textContent()).toMatch(
        /The app’s ffmpeg n9\.0\.2.*LGPL-3\.0.*MP4 \(H\.264\)/
      )
      // Remove asks first.
      await row.getByRole('button', { name: 'Remove' }).click()
      const ask = page.getByRole('alertdialog')
      expect(await ask.textContent()).toMatch(/Its folder in the app’s data folder is deleted/)
      await ask.getByRole('button', { name: 'Remove' }).click()
      await expect.poll(() => row.locator('[data-ffmpeg]').getAttribute('data-ffmpeg')).toBe('none')
      expect(await calls(page, 'ffmpegRemove')).toHaveLength(1)
    } finally {
      await closePage(page)
    }
  })

  it('your own ffmpeg: shown with its license; Remove only forgets it', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('Control+,')
      await settingsArrived(page)
      const row = page.locator('[data-setting-id="video.ffmpeg"]')
      await row.scrollIntoViewIfNeeded()
      await row.getByRole('button', { name: 'Use my own ffmpeg.exe…' }).click()
      await expect.poll(() => row.textContent()).toMatch(/Your own ffmpeg.*GPL-3\.0/)
      expect(await row.textContent()).toMatch(/GPL build you installed yourself/)
      await row.getByRole('button', { name: 'Remove' }).click()
      expect(await page.getByRole('alertdialog').textContent()).toMatch(
        /Your ffmpeg\.exe stays where it is, untouched/
      )
    } finally {
      await closePage(page)
    }
  })
})
