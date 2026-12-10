// Browser test (Phase 7): GIF in the composer's options and in Settings →
// Video & animation, over the in-memory stub. GIF shows Frames and Frame
// length (GPT-Image 2.6 only), says how long one loop is, and turns off
// previews; the message sends them. Fake data only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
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
  h = await startApp('gif-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Call = { name: string; args: unknown[] }

describe('GIF options', () => {
  it('the composer: Frames and Frame length with GIF, previews off, sent with the message', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.locator('[data-composer]').getByRole('button', { name: 'Options' }).click()
      const pop = page.locator('[data-options-popover]')
      expect(await pop.getByRole('slider', { name: 'Frames' }).count()).toBe(0)
      await pop
        .getByRole('radiogroup', { name: 'File format' })
        .getByRole('radio', { name: 'GIF' })
        .click()
      await expect.poll(() => pop.getByRole('slider', { name: 'Frames' }).count()).toBe(1)
      expect(await pop.getByRole('slider', { name: 'Frame length (ms)' }).count()).toBe(1)
      expect(await pop.locator('[data-gif-note]').textContent()).toMatch(
        /9 frames × 200 ms = 1\.8 s per loop.*estimated at 1\.25× one image.*No masks, markup or previews/s
      )
      // Previews can't stream with GIF.
      const previews = pop.getByRole('radiogroup', { name: 'Previews' })
      expect(await previews.getByRole('radio', { name: '2' }).isDisabled()).toBe(true)
      await pop.getByRole('slider', { name: 'Frames' }).fill('4')
      await expect
        .poll(() => pop.locator('[data-gif-note]').textContent())
        .toMatch(/4 frames × 200 ms = 0\.8 s/)
      await page.keyboard.press('Escape')
      await page.getByRole('textbox', { name: 'Message' }).fill('a kite looping')
      await page.keyboard.press('Control+Enter')
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (globalThis as unknown as { stub: { calls: Call[] } }).stub.calls.filter(
                (c) => c.name === 'send'
              ).length
          )
        )
        .toBe(1)
      const sent = await page.evaluate(
        () =>
          (globalThis as unknown as { stub: { calls: Call[] } }).stub.calls.find(
            (c) => c.name === 'send'
          )!.args[2] as { image: { format: string; extras: Record<string, unknown> } }
      )
      expect(sent.image.format).toBe('gif')
      expect(sent.image.extras.frameCount).toBe(4)
    } finally {
      await closePage(page)
    }
  })

  it('Settings → Video & animation: GIF defaults, and video says OpenAI shut it down', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('Control+,')
      await settingsArrived(page)
      const gif = page.locator('[data-setting-id="video.gif"]')
      await gif.scrollIntoViewIfNeeded()
      expect(await gif.getByRole('slider', { name: 'Frames' }).count()).toBe(1)
      expect(await gif.locator('[data-gif-note]').textContent()).toMatch(/1\.8 s per loop/)
      expect(await page.locator('[data-setting-id="video.status"]').textContent()).toMatch(
        // Phase 9b: Google video (Gemini Omni); no Veo, and no OpenAI video.
        /Gemini Omni.*No Veo.*OpenAI shut down its video API in September 2026/s
      )
    } finally {
      await closePage(page)
    }
  })
})
