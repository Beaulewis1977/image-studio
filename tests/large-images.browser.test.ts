// Browser test (1.10.0): large images (over 40 MP) over the in-memory stub.
// A chat's image card and Compare show a large image's smaller on-screen
// preview and say so (the file is never changed), and the mask editor
// refuses one before it's decoded, with Open with Windows and Show in folder.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('large-images-browser')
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

/** Two images in the gallery (an 8K one and a 1K one) and a chat whose reply has both. */
async function seed(page: Page): Promise<void> {
  await page.evaluate(() => {
    const now = Date.now()
    const stub = (
      globalThis as unknown as {
        stub: { chats: Record<string, unknown[]>; gallery: { images: unknown[] } }
      }
    ).stub
    const image = (id: string, width: number, height: number) => ({
      id,
      path: `C:\\Users\\alex\\Pictures\\Image Studio\\${id}.png`,
      name: id,
      format: 'png',
      mime: 'image/png',
      width,
      height,
      sessionId: 's-4',
      messageId: 'a-large',
      prompt: 'a glass apple',
      createdAt: now
    })
    stub.gallery.images.unshift(image('img-huge', 8192, 8192), image('img-small', 1024, 1024))
    stub.chats['s-4'] = [
      {
        id: 'u-large',
        sessionId: 's-4',
        role: 'user',
        createdAt: now - 2,
        updatedAt: now - 2,
        status: 'done',
        text: 'a glass apple'
      },
      {
        id: 'a-large',
        sessionId: 's-4',
        role: 'assistant',
        createdAt: now - 1,
        updatedAt: now - 1,
        status: 'done',
        text: '',
        replyTo: 'u-large',
        items: [
          { type: 'image', key: 'k1', at: 0, status: 'done', assetId: 'img-huge' },
          { type: 'image', key: 'k2', at: 0, status: 'done', assetId: 'img-small' }
        ]
      }
    ]
  })
}

describe('large images (1.10.0)', () => {
  it('a chat’s image card shows a large image’s smaller preview and says so', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seed(page)
      await page
        .locator('[data-main-sidebar] [data-sidebar-row="pinned:s-4"] [data-row-main]')
        .click()
      const cards = page.locator('[data-image-card="done"]')
      await expect.poll(() => cards.count()).toBe(2)
      const big = cards.nth(0)
      await expect.poll(() => big.locator('img').getAttribute('src')).toMatch(/\/thumb-512/)
      expect(await big.locator('[data-shown-smaller]').count()).toBe(1)
      expect(await page.locator('[data-card-smaller]').textContent()).toBe(
        'Shown smaller here (8192×8192, 67 MP). Open it to see it full size.'
      )
      // A 1K image is shown as it is, with no note.
      const small = cards.nth(1)
      await expect.poll(() => small.locator('img').getAttribute('src')).not.toMatch(/thumb/)
      expect(await page.locator('[data-card-smaller]').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('the mask editor refuses a large image before it’s opened, with other ways to work on it', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: { nextAttach: string[] } }).stub.nextAttach = [
          'huge.png'
        ]
      })
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(() => page.locator('[data-tray-item]').count()).toBe(1)
      await page.locator('[data-tray-item]').hover()
      await page.getByRole('button', { name: /Options for huge/ }).click()
      await page.getByRole('menuitem', { name: /Paint a mask/ }).click()
      const refusal = page.locator('[data-mask-too-large]')
      await refusal.waitFor()
      expect(await refusal.textContent()).toContain(
        'Masks and markup can be painted on images up to 40 megapixels; this one is 8192×8192, 67 MP.'
      )
      expect(await page.locator('[data-mask-editor]').count()).toBe(0)
      // Its pixels were never loaded.
      expect(await calls(page, 'imageBytes')).toEqual([])
      await refusal.getByRole('button', { name: 'Open with Windows' }).click()
      await expect.poll(async () => (await calls(page, 'openImageFile')).length).toBe(1)
      await refusal.getByRole('button', { name: 'Show in folder' }).click()
      await expect.poll(async () => (await calls(page, 'showImageInFolder')).length).toBe(1)
      const id = (await calls(page, 'openImageFile'))[0].args[0]
      expect((await calls(page, 'showImageInFolder'))[0].args[0]).toBe(id)
      await refusal.getByRole('button', { name: 'Close' }).click()
      await expect.poll(() => refusal.count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('Compare shows a large image’s smaller preview and says so in its Size row', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seed(page)
      await page.locator('[data-main-sidebar]').getByText('Gallery').click()
      await page.locator('#gallery-cell-img-huge').click()
      await page.locator('#gallery-cell-img-small').click({ modifiers: ['Control'] })
      await page.keyboard.press('c')
      const side = page.locator('[data-compare-side]')
      await expect.poll(() => side.locator('img').count()).toBe(2)
      const srcs = await side.locator('img').evaluateAll((l) => l.map((i) => i.getAttribute('src')))
      expect(srcs.filter((s) => /\/thumb-512/.test(s ?? ''))).toHaveLength(1)
      expect(await page.locator('[data-compare-row="Size"]').textContent()).toContain(
        '8192×8192 (shown smaller here: open it on its own to see it full size)'
      )
    } finally {
      await closePage(page)
    }
  })

  it('the viewer says when it can’t show an image, with Open with Windows and Show in folder', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seed(page)
      await page
        .locator('[data-main-sidebar] [data-sidebar-row="pinned:s-4"] [data-row-main]')
        .click()
      const cards = page.locator('[data-image-card="done"]')
      await expect.poll(() => cards.count()).toBe(2)
      // The test page can't load the app's images (no studio-asset:// here):
      // the viewer can't show this one.
      await cards.nth(1).hover()
      await cards.nth(1).getByRole('button', { name: 'Open full size' }).last().click()
      const note = page.locator('[data-viewer-stage] [data-large-note]')
      await note.waitFor()
      expect(await note.textContent()).toContain(
        'This image couldn’t be shown here (1024×1024, 1 MP). It’s kept as it is.'
      )
      await note.getByRole('button', { name: 'Open with Windows' }).click()
      await expect.poll(async () => (await calls(page, 'openImageFile')).length).toBe(1)
      expect((await calls(page, 'openImageFile'))[0].args[0]).toBe('img-small')
      await note.getByRole('button', { name: 'Show in folder' }).click()
      await expect.poll(async () => (await calls(page, 'showImageInFolder')).length).toBe(1)
    } finally {
      await closePage(page)
    }
  })
})

describe('Upscale (1.10.0)', () => {
  it('from the image card: 8K is off for an image under 2K (with why), and 2K goes as the target', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seed(page)
      await page
        .locator('[data-main-sidebar] [data-sidebar-row="pinned:s-4"] [data-row-main]')
        .click()
      const card = page.locator('[data-image-card="done"]').nth(1)
      await card.hover()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: 'Upscale… (Nano Banana 3)' }).click()
      const dialog = page.locator('[data-image-action="upscale"]')
      await dialog.waitFor()
      expect(await dialog.locator('[data-action-model]').textContent()).toMatch(
        /Nano Banana 3|gemini-nano-banana-3/
      )
      expect(await dialog.locator('[data-upscale-8k]').textContent()).toBe(
        '8K needs an image of at least 2K (this one is 1024×1024): upscale it to 2K first, then that one to 8K.'
      )
      await dialog.getByRole('combobox', { name: 'Upscale to' }).click()
      expect(
        await page.getByRole('option', { name: '8K' }).getAttribute('data-disabled')
      ).not.toBeNull()
      await page.getByRole('option', { name: '4K' }).click()
      const run = dialog.locator('[data-action-run]')
      await expect.poll(() => run.textContent()).toBe('Upscale to 4K')
      await expect.poll(() => run.isEnabled()).toBe(true)
      await run.click()
      await expect.poll(async () => (await calls(page, 'runImageAction')).length).toBe(1)
      const [, action, o] = (await calls(page, 'runImageAction'))[0].args as [
        string,
        { kind: string; sourceId: string },
        { target?: string }
      ]
      expect(action).toEqual({ kind: 'upscale', sourceId: 'img-small' })
      expect(o.target).toBe('4K')
    } finally {
      await closePage(page)
    }
  })
})
