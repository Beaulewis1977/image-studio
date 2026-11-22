// Browser test (Phase 7): Convert… on an animation in a chat, and Make
// animation… from stills in the gallery, over the in-memory stub. The
// dialog says it's free and local, sends a recipe (never a command line),
// and keeps the frames in the order you set.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('convert-browser')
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

async function withGif(page: Page): Promise<void> {
  await page.evaluate(() => {
    const now = Date.now()
    const stub = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
    stub.chats['s-4'] = [
      {
        id: 'u-gif',
        sessionId: 's-4',
        role: 'user',
        createdAt: now - 2,
        updatedAt: now - 2,
        status: 'done',
        text: 'a kite looping'
      },
      {
        id: 'a-gif',
        sessionId: 's-4',
        role: 'assistant',
        createdAt: now - 1,
        updatedAt: now - 1,
        status: 'done',
        text: '',
        replyTo: 'u-gif',
        items: [{ type: 'image', key: 'k1', at: 0, status: 'done', assetId: 'anim-1' }]
      }
    ]
  })
}

describe('Convert…', () => {
  it('from a chat’s GIF: free and local, WebP by default, sends a recipe', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { ffmpeg: 'ready' })
    try {
      await withGif(page)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      // The GIF's own card (its MP4 conversion has one under it).
      const card = page.locator('[data-image-card="done"]').first()
      await expect.poll(() => card.count()).toBe(1)
      const under = page.locator('[data-image-family] [data-conversions] [data-image-card="done"]')
      await expect.poll(() => under.count()).toBe(1)
      await card.hover()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: /Convert…/ }).click()
      const dialog = page.locator('[data-convert-dialog]')
      await expect.poll(() => dialog.count()).toBe(1)
      expect(await dialog.locator('[data-convert-free]').textContent()).toMatch(
        /Free: it runs on this PC with ffmpeg, and nothing is sent anywhere/
      )
      expect(await dialog.textContent()).toMatch(/1\.80 s · 9 frames/)
      await dialog.getByRole('radio', { name: 'GIF' }).click()
      await dialog.locator('[data-convert-run]').click()
      await expect.poll(async () => (await calls(page, 'convertStart')).length).toBe(1)
      const [recipe] = (await calls(page, 'convertStart'))[0].args as [Record<string, unknown>]
      expect(recipe).toEqual({ inputs: ['anim-1'], steps: [], output: { format: 'gif', plays: 0 } })
      await expect.poll(() => page.getByText('Saved as a new image').count()).toBeGreaterThan(0)
      // The new GIF shows in the chat, under the image it came from.
      await expect.poll(() => under.count()).toBe(2)
      expect(await under.nth(1).locator('[data-image-made]').textContent()).toBe(
        'Converted to GIF on this PC (free)'
      )
      expect(await page.locator('[data-conversion-running]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('without ffmpeg: says where to set it up, and can’t start', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await withGif(page)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      // The GIF's own card (its MP4 conversion has one under it).
      const card = page.locator('[data-image-card="done"]').first()
      await card.hover()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: /Convert…/ }).click()
      const dialog = page.locator('[data-convert-dialog]')
      await expect
        .poll(() => dialog.locator('[data-convert-problem]').textContent())
        .toMatch(/Set up ffmpeg first: Settings → Video & animation/)
      expect(await dialog.locator('[data-convert-run]').isDisabled()).toBe(true)
    } finally {
      await closePage(page)
    }
  })

  it('Make animation… from gallery stills keeps the order you set', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { ffmpeg: 'ready' })
    try {
      await page.locator('[data-main-sidebar]').getByText('Gallery').click()
      const tiles = page.locator('[data-gallery-id]')
      await expect.poll(() => tiles.count()).toBeGreaterThan(2)
      const first = await tiles.nth(0).getAttribute('data-gallery-id')
      const second = await tiles.nth(1).getAttribute('data-gallery-id')
      await tiles.nth(0).click()
      await tiles.nth(1).click({ modifiers: ['Control'] })
      await page.locator('[data-bulk-convert]').click()
      const dialog = page.locator('[data-convert-dialog]')
      await expect.poll(() => dialog.locator('[data-frame]').count()).toBe(2)
      expect(await dialog.textContent()).toMatch(/2 images become the frames, in this order/)
      await dialog.getByRole('button', { name: 'Move frame 1 later' }).click()
      // Too short for the rate: said, and it can't start.
      await dialog.getByRole('spinbutton', { name: 'Frame length (ms)' }).fill('20')
      await dialog.getByRole('combobox', { name: 'Frames per second' }).click()
      await page.getByRole('option', { name: '10 fps' }).click()
      await expect
        .poll(() => dialog.locator('[data-convert-problem]').textContent())
        .toMatch(/At 10 frames per second each frame must last at least 100 ms/)
      expect(await dialog.locator('[data-convert-run]').isDisabled()).toBe(true)
      await dialog.getByRole('spinbutton', { name: 'Frame length (ms)' }).fill('300')
      await dialog.locator('[data-convert-run]').click()
      await expect.poll(async () => (await calls(page, 'convertStart')).length).toBe(1)
      const [recipe] = (await calls(page, 'convertStart'))[0].args as [Record<string, unknown>]
      expect(recipe).toMatchObject({ inputs: [second, first], frameMs: 300 })
    } finally {
      await closePage(page)
    }
  })
})
