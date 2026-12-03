// Browser test (Phase 14c) over the in-memory stub: keep everything outside
// the mask. The mask editor's switch, "Keep needs PNG" with Use PNG (nothing
// changes by itself), the flag on the message, and the card showing the kept
// version first with its check and the model's own result a click away.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('keep-mask-browser')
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

describe('keep everything outside the mask', () => {
  it('the switch, Keep needs PNG with Use PNG, and the flag on a masked edit', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.getByRole('radio', { name: 'Direct' }).click()
      // JPEG first: the note shows only once there's a mask.
      await page.getByRole('button', { name: 'Options' }).click()
      await page.getByRole('radio', { name: 'JPEG' }).click()
      await page.keyboard.press('Escape')
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: { nextAttach: string[] } }).stub.nextAttach = [
          'photo.png'
        ]
      })
      await page.getByRole('button', { name: 'Attach images' }).click()
      const items = page.locator('[data-tray-item]')
      await expect.poll(() => items.count()).toBe(1)
      expect(await page.locator('[data-keep-png]').count()).toBe(0)
      await items.first().hover()
      await page.getByRole('button', { name: /Options for photo/ }).click()
      await page.getByRole('menuitem', { name: /Paint a mask/ }).click()
      const mask = page.locator('[data-mask-editor="mask"]')
      await expect.poll(() => mask.getAttribute('data-ready')).toBe('true')
      const sw = mask.getByRole('switch', { name: 'Keep everything outside the mask exactly' })
      expect(await sw.getAttribute('data-state')).toBe('checked')
      await page.keyboard.press('r')
      await page.keyboard.press('Enter')
      await mask.locator('[data-save-layer]').click()
      await expect.poll(() => mask.count()).toBe(0)
      // A mask and JPEG: the note and its button; nothing changed by itself.
      const note = page.locator('[data-keep-png]')
      await note.waitFor()
      expect(await calls(page, 'setSessionOptions')).not.toContainEqual(
        expect.objectContaining({ args: [expect.anything(), { image: { format: 'png' } }] })
      )
      await note.getByRole('button', { name: 'Use PNG' }).click()
      await expect.poll(() => note.count()).toBe(0)
      const box = page.getByRole('textbox', { name: 'Message' })
      await box.fill('a boat')
      await box.press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      const sent = (await calls(page, 'send'))[0].args[2] as {
        keep?: boolean
        image: { format: string }
      }
      expect(sent.keep).toBe(true)
      expect(sent.image.format).toBe('png')
    } finally {
      await closePage(page)
    }
  })

  it('the card shows the kept version first, its check, and the model’s result a click away', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const now = Date.now()
        const stub = (
          globalThis as unknown as {
            stub: { chats: Record<string, unknown[]>; gallery: { images: unknown[] } }
          }
        ).stub
        for (const id of ['img-model', 'img-kept'])
          stub.gallery.images.push({
            id,
            path: `C:\\Users\\alex\\Pictures\\Image Studio\\${id}.png`,
            name: id,
            format: 'png',
            mime: 'image/png',
            width: 64,
            height: 48,
            sessionId: 's-4',
            messageId: 'a-keep',
            createdAt: now
          })
        stub.chats['s-4'] = [
          {
            id: 'u-keep',
            sessionId: 's-4',
            role: 'user',
            createdAt: now - 2,
            updatedAt: now - 2,
            status: 'done',
            text: 'a boat'
          },
          {
            id: 'a-keep',
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now - 1,
            updatedAt: now - 1,
            status: 'done',
            text: '',
            replyTo: 'u-keep',
            items: [
              {
                type: 'image',
                key: 'k',
                at: 0,
                status: 'done',
                assetId: 'img-model',
                keep: { state: 'kept', keptId: 'img-kept', checked: 1536 }
              }
            ]
          }
        ]
      })
      await page
        .locator('[data-main-sidebar] [data-sidebar-row="pinned:s-4"] [data-row-main]')
        .click()
      const line = page.locator('[data-keep-line="kept"]')
      await line.waitFor()
      expect(await line.textContent()).toContain(
        'Checked: 0 pixels changed outside the mask (1,536 compared).'
      )
      const img = page.locator('[data-image-card] img').first()
      await expect.poll(() => img.getAttribute('src')).toContain('img-kept')
      await line.getByRole('switch', { name: 'Show the model’s own result' }).click()
      await expect.poll(() => img.getAttribute('src')).toContain('img-model')
    } finally {
      await closePage(page)
    }
  })

  it('a masked edit’s card has “Keep outside the mask”; pressed again it says so', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const now = Date.now()
        const stub = (
          globalThis as unknown as {
            stub: { chats: Record<string, unknown[]>; gallery: { images: unknown[] } }
          }
        ).stub
        stub.gallery.images.push({
          id: 'img-masked',
          path: 'C:\\Users\\alex\\Pictures\\Image Studio\\img-masked.png',
          name: 'img-masked',
          format: 'png',
          mime: 'image/png',
          width: 64,
          height: 48,
          sessionId: 's-4',
          messageId: 'a-masked',
          createdAt: now
        })
        stub.chats['s-4'] = [
          {
            id: 'u-masked',
            sessionId: 's-4',
            role: 'user',
            createdAt: now - 2,
            updatedAt: now - 2,
            status: 'done',
            text: 'a boat'
          },
          {
            id: 'a-masked',
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now - 1,
            updatedAt: now - 1,
            status: 'done',
            text: '',
            replyTo: 'u-masked',
            items: [
              {
                type: 'image',
                key: 'k',
                at: 0,
                status: 'done',
                assetId: 'img-masked',
                masked: true
              }
            ]
          }
        ]
      })
      await page
        .locator('[data-main-sidebar] [data-sidebar-row="pinned:s-4"] [data-row-main]')
        .click()
      const button = page.locator('[data-keep-button]')
      await button.waitFor()
      expect(await button.textContent()).toBe('Keep outside the mask')
      await button.click()
      await page.locator('[data-keep-line="kept"]').waitFor()
      await button.click()
      await page.getByText('Already kept outside the mask: no second copy was made.').waitFor()
    } finally {
      await closePage(page)
    }
  })
})
