// Browser test (Phase 14c) over the in-memory stub: keep everything outside
// the mask is only a button on a masked edit's card (no switch, nothing on the
// message). The card finds the kept version by its lineage, shows it first
// with its check and the model's own result a click away; it doesn't depend
// on its reply.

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

/** A chat (s-4) whose reply has one masked edit (img-model), and maybe its kept version. */
async function seed(page: Page, o: { kept?: boolean; status?: string } = {}): Promise<void> {
  await page.evaluate((o) => {
    const now = Date.now()
    const stub = (
      globalThis as unknown as {
        stub: { chats: Record<string, unknown[]>; gallery: { images: unknown[] } }
      }
    ).stub
    const image = (id: string, extra: Record<string, unknown>) => ({
      id,
      path: `C:\\Users\\alex\\Pictures\\Image Studio\\${id}.png`,
      name: id,
      format: 'png',
      mime: 'image/png',
      width: 64,
      height: 48,
      sessionId: 's-4',
      messageId: 'a-keep',
      createdAt: now,
      ...extra
    })
    stub.gallery.images.push(
      image('img-model', {
        lineage: { kind: 'mask', parentId: 'img-photo', inputIds: ['img-photo'], maskId: 'm-1' }
      })
    )
    if (o.kept)
      stub.gallery.images.push(
        image('img-kept', {
          lineage: { kind: 'keep', parentId: 'img-model', inputIds: ['img-model', 'img-photo'] },
          kept: { checked: 1536, comparedWith: 'sent', resized: false }
        })
      )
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
        status: o.status ?? 'done',
        text: '',
        replyTo: 'u-keep',
        items: [{ type: 'image', key: 'k', at: 0, status: 'done', assetId: 'img-model' }]
      }
    ]
  }, o)
  await page.locator('[data-main-sidebar] [data-sidebar-row="pinned:s-4"] [data-row-main]').click()
}

describe('keep everything outside the mask', () => {
  it('no switch in the mask editor, and nothing about keep on the message', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.getByRole('radio', { name: 'Direct' }).click()
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: { nextAttach: string[] } }).stub.nextAttach = [
          'photo.png'
        ]
      })
      await page.getByRole('button', { name: 'Attach images' }).click()
      const items = page.locator('[data-tray-item]')
      await expect.poll(() => items.count()).toBe(1)
      await items.first().hover()
      await page.getByRole('button', { name: /Options for photo/ }).click()
      await page.getByRole('menuitem', { name: /Paint a mask/ }).click()
      const mask = page.locator('[data-mask-editor="mask"]')
      await expect.poll(() => mask.getAttribute('data-ready')).toBe('true')
      expect(await mask.getByRole('switch').count()).toBe(0)
      await page.keyboard.press('r')
      await page.keyboard.press('Enter')
      await mask.locator('[data-save-layer]').click()
      await expect.poll(() => mask.count()).toBe(0)
      const box = page.getByRole('textbox', { name: 'Message' })
      await box.fill('a boat')
      await box.press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      expect((await calls(page, 'send'))[0].args[2]).not.toHaveProperty('keep')
    } finally {
      await closePage(page)
    }
  })

  it('the card finds the kept version by its lineage: shown first, the model’s result a click away', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seed(page, { kept: true })
      const line = page.locator('[data-keep-line="kept"]')
      await line.waitFor()
      expect(await line.textContent()).toContain(
        'Checked: 0 pixels changed outside the mask (1,536 compared).'
      )
      expect(await page.locator('[data-keep-button]').count()).toBe(0)
      const img = page.locator('[data-image-card] img').first()
      await expect.poll(() => img.getAttribute('src')).toContain('img-kept')
      await line.getByRole('switch', { name: 'Show the model’s own result' }).click()
      await expect.poll(() => img.getAttribute('src')).toContain('img-model')
    } finally {
      await closePage(page)
    }
  })

  it('“Keep outside the mask” on a masked edit’s card makes and shows the kept version', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seed(page)
      const button = page.locator('[data-keep-button]')
      await button.waitFor()
      expect(await button.textContent()).toBe('Keep outside the mask')
      await button.click()
      await page.locator('[data-keep-line="kept"]').waitFor()
      await expect
        .poll(() => page.locator('[data-image-card] img').first().getAttribute('src'))
        .toContain('img-model-kept')
      expect(await button.count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('independent of its reply: offered while the reply still runs', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seed(page, { status: 'streaming' })
      const button = page.locator('[data-keep-button]')
      await button.waitFor()
      expect(await button.textContent()).toBe('Keep outside the mask')
      expect(await button.isDisabled()).toBe(false)
      await button.click()
      await page.locator('[data-keep-line="kept"]').waitFor()
      expect((await calls(page, 'keepOutsideMask'))[0].args).toEqual(['img-model'])
    } finally {
      await closePage(page)
    }
  })
})
