// Browser test (1.10.0): large images (over 40 MP) over the in-memory stub.
// A chat's image card and Compare show a large image's smaller on-screen
// preview and say so (the file is never changed), and the mask editor
// refuses one before it's decoded, with Open with Windows and Show in folder
// for a library file only. Round 1 of the review: cards, sent images and
// Versions never ask for the full file; an Upscale reads as one everywhere.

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
type Held = { stub: { assetHold: (() => void)[] | null } }
/** getAsset waits until release(): a card doesn't know its image's size yet. */
const holdAssets = (page: Page): Promise<void> =>
  page.evaluate(() => {
    ;(globalThis as unknown as Held).stub.assetHold = []
  })
const releaseAssets = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const s = (globalThis as unknown as Held).stub
    const held = s.assetHold ?? []
    s.assetHold = null
    for (const r of held) r()
    return held.length
  })
/** Every <img> on the page whose address is an image's full file. */
const fullFiles = (page: Page): Promise<string[]> =>
  page
    .locator('img')
    .evaluateAll((l) =>
      l
        .map((i) => i.getAttribute('src') ?? '')
        .filter((s) => /^studio-asset:\/\/(img-huge|img-small)(\?|$)/.test(s))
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
      // A 1K image is its on-screen preview too (a card never asks for the
      // full file: round 1 of the review), with no note.
      const small = cards.nth(1)
      await expect.poll(() => small.locator('img').getAttribute('src')).toMatch(/\/thumb-512/)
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
      // An attached file is a copy in the app's own folder: no Open with
      // Windows or Show in folder for it (round 1 of the review).
      expect(await refusal.getByRole('button', { name: 'Open with Windows' }).count()).toBe(0)
      expect(await refusal.getByRole('button', { name: 'Show in folder' }).count()).toBe(0)
      await refusal.getByRole('button', { name: 'Close' }).click()
      await expect.poll(() => refusal.count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('a library image’s mask refusal offers Open with Windows and Show in folder', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seed(page)
      await page
        .locator('[data-main-sidebar] [data-sidebar-row="pinned:s-4"] [data-row-main]')
        .click()
      const big = page.locator('[data-image-card="done"]').nth(0)
      // By keyboard: this page can't load the images, so the two cards are
      // tiny and the next one's buttons sit over this one's.
      await big.getByRole('button', { name: 'More actions' }).focus()
      await page.keyboard.press('Enter')
      await page.getByRole('menuitem', { name: /Mask edit/ }).click()
      const refusal = page.locator('[data-mask-too-large]')
      await refusal.waitFor()
      await refusal.getByRole('button', { name: 'Open with Windows' }).click()
      await expect.poll(async () => (await calls(page, 'openImageFile')).length).toBe(1)
      await refusal.getByRole('button', { name: 'Show in folder' }).click()
      await expect.poll(async () => (await calls(page, 'showImageInFolder')).length).toBe(1)
      expect((await calls(page, 'openImageFile'))[0].args[0]).toBe('img-huge')
      expect((await calls(page, 'showImageInFolder'))[0].args[0]).toBe('img-huge')
    } finally {
      await closePage(page)
    }
  })

  it('cards, the images a message sent and Versions never ask for the full file', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seed(page)
      // The message sent an image too.
      await page.evaluate(() => {
        const stub = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
        const u = stub.chats['s-4'][0] as Record<string, unknown>
        u.attachments = [{ assetId: 'img-huge', role: 'edit' }]
      })
      // Before a card knows its image's size (round 1 of the review: it used
      // to ask for the full file until then).
      await holdAssets(page)
      await page
        .locator('[data-main-sidebar] [data-sidebar-row="pinned:s-4"] [data-row-main]')
        .click()
      const cards = page.locator('[data-image-card="done"]')
      await expect.poll(() => cards.count()).toBe(2)
      await expect.poll(() => page.locator('[data-user-attachments] img').count()).toBe(1)
      const srcs = await cards
        .locator('img')
        .evaluateAll((l) => l.map((i) => i.getAttribute('src')))
      expect(srcs.every((s) => /\/thumb-512$/.test(s ?? ''))).toBe(true)
      expect(await page.locator('[data-user-attachments] img').getAttribute('src')).toMatch(
        /\/thumb-256$/
      )
      expect(await fullFiles(page)).toEqual([])
      expect(await releaseAssets(page)).toBeGreaterThan(0)
      await expect.poll(() => page.locator('[data-card-smaller]').count()).toBe(1)
      expect(await fullFiles(page)).toEqual([])
      // Versions: the picked version is its preview too.
      const small = cards.nth(1)
      await small.hover()
      await small.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: /Versions/ }).click()
      const dialog = page.locator('[data-lineage-dialog]')
      await dialog.waitFor()
      await expect
        .poll(() => dialog.locator('img[alt="a glass apple"]').getAttribute('src'))
        .toMatch(/\/thumb-512$/)
      expect(await fullFiles(page)).toEqual([])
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
        '8K (upscaled by Google) needs an image of at least 2K (this one is 1024×1024): upscale it to 2K first, then that one to 8K.'
      )
      await dialog.getByRole('combobox', { name: 'Upscale to' }).click()
      // 8K is named as it's made (round 1 of the review), off here (under 2K).
      expect(
        await page
          .getByRole('option', { name: '8K (upscaled by Google)' })
          .getAttribute('data-disabled')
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

  it('an Upscale reads as one: in the chat, its queue and What was sent (with its size)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seed(page)
      await page.evaluate(() => {
        const now = Date.now()
        const stub = (
          globalThis as unknown as {
            stub: { chats: Record<string, unknown[]>; gallery: { images: unknown[] } }
          }
        ).stub
        const send = (size: string) => ({
          mode: 'direct',
          chatModel: { provider: 'openai', model: 'gpt-6.2-sol' },
          imageModel: { provider: 'google', model: 'gemini-nano-banana-3' },
          videoModel: null,
          image: {
            size: 'auto',
            quality: 'auto',
            count: 1,
            format: 'png',
            background: 'auto',
            partialImages: 0,
            extras: { image_size: size }
          },
          reasoningEffort: 'default',
          stream: false
        })
        stub.gallery.images.unshift({
          id: 'img-up',
          path: 'C:\\Users\\alex\\Pictures\\Image Studio\\img-up.png',
          name: 'img-up',
          format: 'png',
          mime: 'image/png',
          width: 4096,
          height: 4096,
          sessionId: 's-4',
          messageId: 'a-up',
          options: {
            size: 'auto',
            quality: 'auto',
            count: 1,
            format: 'png',
            background: 'auto',
            extras: { image_size: '8K' }
          },
          imageRef: { provider: 'google', model: 'gemini-nano-banana-3' },
          lineage: { kind: 'upscale', parentId: 'img-small', inputIds: ['img-small'] },
          createdAt: now
        })
        stub.chats['s-4'].push(
          {
            id: 'u-up',
            sessionId: 's-4',
            role: 'user',
            createdAt: now + 1,
            updatedAt: now + 1,
            status: 'done',
            text: '',
            send: send('8K'),
            action: { kind: 'upscale', sourceId: 'img-small' },
            attachments: [{ assetId: 'img-small', role: 'edit' }]
          },
          {
            id: 'a-up',
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now + 2,
            updatedAt: now + 2,
            status: 'done',
            text: '',
            replyTo: 'u-up',
            items: [{ type: 'image', key: 'k3', at: 0, status: 'done', assetId: 'img-up' }]
          },
          {
            id: 'q-up',
            sessionId: 's-4',
            role: 'user',
            createdAt: now + 3,
            updatedAt: now + 3,
            status: 'queued',
            queueOrder: 1,
            text: '',
            send: send('4K'),
            action: { kind: 'upscale', sourceId: 'img-small' },
            attachments: [{ assetId: 'img-small', role: 'edit' }]
          }
        )
      })
      await page
        .locator('[data-main-sidebar] [data-sidebar-row="pinned:s-4"] [data-row-main]')
        .click()
      // In the chat: what it is, and no empty bubble.
      await expect
        .poll(() => page.locator('[data-user-action]').last().textContent())
        .toBe('Upscale to 8K (upscaled by Google), no prompt')
      expect(await page.locator('[data-user-text]').count()).toBe(1)
      // In the queue: what it is, and nothing to edit.
      const queued = page.locator('[data-queued-upscale]')
      await expect.poll(() => queued.textContent()).toBe('Upscale to 4K, no prompt')
      expect(await page.locator('[data-queue]').getByRole('button', { name: 'Edit' }).count()).toBe(
        0
      )
      // What was sent: what it is, the size it asked for; nothing to reuse.
      const card = page.locator('[data-image-card="done"]').nth(2)
      await card.hover()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.locator('[data-card-sent]').click()
      const sent = page.getByRole('dialog', { name: 'What was sent' })
      await expect
        .poll(() => sent.locator('[data-sent-prompt-from]').textContent())
        .toBe('Upscale to 8K (upscaled by Google), no prompt')
      await sent.locator('summary', { hasText: /^Settings$/ }).click()
      expect(
        await sent
          .locator('dt', { hasText: /^image_size$/ })
          .locator('xpath=following-sibling::dd[1]')
          .textContent()
      ).toBe('8K (upscaled by Google)')
      expect(await sent.locator('[data-reuse-direct]').count()).toBe(0)
      await sent.getByRole('button', { name: 'Copy details' }).click()
      await expect.poll(async () => (await calls(page, 'copyText')).length).toBe(1)
      const details = String((await calls(page, 'copyText'))[0].args[0])
      expect(details).toContain('Upscale to 8K (upscaled by Google), no prompt')
      expect(details).toContain('image_size 8K (upscaled by Google)')
    } finally {
      await closePage(page)
    }
  })
})
