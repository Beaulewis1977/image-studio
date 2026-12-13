// Browser test: the composer's attachment tray over the in-memory stub —
// attaching shows each image's job (Edit / Ref) and "contains location" (a
// copy without it goes, by default); Details lists what's sent; HEIC is
// refused with what to do; an image the model can't take as it is asks
// before a copy is made, then sends the copy.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('edits-browser')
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
const nextAttach = (page: Page, names: string[]): Promise<void> =>
  page.evaluate((list) => {
    ;(globalThis as unknown as { stub: { nextAttach: string[] } }).stub.nextAttach = list
  }, names)

type Hold = { stub: { estimateHold: (() => void)[] | null } }
/** Estimates wait (unanswered) until releaseEstimates. */
const holdEstimates = (page: Page): Promise<void> =>
  page.evaluate(() => {
    ;(globalThis as unknown as Hold).stub.estimateHold = []
  })
const releaseEstimates = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const s = (globalThis as unknown as Hold).stub
    const waiting = s.estimateHold ?? []
    s.estimateHold = null
    for (const r of waiting) r()
  })

describe('attachment tray', () => {
  it('shows each image’s job and location, lists what’s sent, and sends the copy without location', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await nextAttach(page, ['Holiday gps.jpg', 'ref.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(() => page.locator('[data-tray-item]').count()).toBe(2)
      const tray = page.locator('[data-attachment-tray]')
      expect(await tray.locator('[data-tray-item]').first().textContent()).toContain('Edit')
      expect(await tray.locator('[data-tray-item]').nth(1).textContent()).toContain('Ref')
      expect(await page.locator('[data-location-badge]').textContent()).toMatch(
        /removed before sending/
      )
      await page.locator('[data-tray-details-toggle]').click()
      await expect
        .poll(() => page.locator('[data-tray-details]').textContent())
        .toMatch(/Sends a copy: PNG 1024×768.*Metadata sent: EXIF: Camera: PhoneCo/s)
      await page.getByRole('textbox', { name: 'Message' }).fill('make it night')
      await page.keyboard.press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      const sent = (await calls(page, 'send'))[0].args[2] as {
        attachments: { assetId: string; role: string; sendAssetId?: string }[]
      }
      expect(sent.attachments).toHaveLength(2)
      expect(sent.attachments[0].role).toBe('edit')
      expect(sent.attachments[0].sendAssetId).toMatch(/-noloc$/)
      expect(sent.attachments[1].sendAssetId).toBeUndefined()
      // The tray is empty after sending; the message shows its images.
      await expect.poll(() => page.locator('[data-tray-item]').count()).toBe(0)
      await expect.poll(() => page.locator('[data-user-attachments] li').count()).toBe(2)
    } finally {
      await closePage(page)
    }
  })

  it('“Send with its location” sends the image as it is (and says so)', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await nextAttach(page, ['gps.jpg'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(() => page.locator('[data-tray-item]').count()).toBe(1)
      await page.locator('[data-tray-item]').hover()
      await page.getByRole('button', { name: /Options for gps/ }).click()
      await page.getByRole('menuitem', { name: 'Send with its location' }).click()
      await expect
        .poll(() => page.locator('[data-location-badge]').textContent())
        .toMatch(/will be sent/)
      await page.getByRole('textbox', { name: 'Message' }).fill('x')
      await page.keyboard.press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      const sent = (await calls(page, 'send'))[0].args[2] as {
        attachments: { sendAssetId?: string }[]
      }
      expect(sent.attachments[0].sendAssetId).toBeUndefined()
    } finally {
      await closePage(page)
    }
  })

  it('a second Send while the first is checking the images never sends twice', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await nextAttach(page, ['ref.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(() => page.locator('[data-tray-item]').count()).toBe(1)
      await page.getByRole('textbox', { name: 'Message' }).fill('twice?')
      await page.keyboard.press('Control+Enter')
      await page.keyboard.press('Control+Enter')
      await page.keyboard.press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      await page.waitForTimeout(400)
      expect(await calls(page, 'send')).toHaveLength(1)
    } finally {
      await closePage(page)
    }
  })

  it('refuses HEIC with what to do instead', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await nextAttach(page, ['IMG_0001.HEIC'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect
        .poll(() => page.locator('[data-sonner-toast]').textContent())
        .toMatch(/Save it as JPEG or PNG first/)
      expect(await page.locator('[data-tray-item]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('asks before making a copy the model needs, then sends the copy', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await nextAttach(page, ['big.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(() => page.locator('[data-tray-item]').count()).toBe(1)
      await page.getByRole('textbox', { name: 'Message' }).fill('brighter')
      await page.keyboard.press('Control+Enter')
      const dialog = page.getByRole('alertdialog')
      await expect.poll(() => dialog.textContent()).toMatch(/smaller copy \(3000×2000\)/)
      // Nothing made or sent before you OK it.
      expect(await calls(page, 'addImageCopy')).toHaveLength(0)
      expect(await calls(page, 'send')).toHaveLength(0)
      await dialog.getByRole('button', { name: 'Make copies and send' }).click()
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      const copy = (await calls(page, 'addImageCopy'))[0].args
      expect(copy[2]).toEqual(['smaller'])
      const sent = (await calls(page, 'send'))[0].args[2] as {
        attachments: { sendAssetId?: string; changes?: string[] }[]
      }
      expect(sent.attachments[0].sendAssetId).toMatch(/-copy/)
      expect(sent.attachments[0].changes).toEqual(['smaller'])
    } finally {
      await closePage(page)
    }
  })
})

describe('mask editor', () => {
  it('works from the keyboard alone: a shape, undo, redo, invert, then “Use this mask”', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await nextAttach(page, ['photo.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(() => page.locator('[data-tray-item]').count()).toBe(1)
      await page.locator('[data-tray-item]').hover()
      await page.getByRole('button', { name: /Options for photo/ }).click()
      await page.getByRole('menuitem', { name: /Paint a mask/ }).click()
      const editor = page.locator('[data-mask-editor="mask"]')
      await expect.poll(() => editor.count()).toBe(1)
      const coverage = editor.locator('[data-mask-coverage]')
      // Keys work once the image has loaded.
      await expect.poll(() => editor.getAttribute('data-ready')).toBe('true')
      await expect.poll(() => coverage.textContent()).toMatch(/covers 0%/)
      // R: a rectangle in the middle (a quarter of each side); Enter adds it.
      await page.keyboard.press('r')
      await page.keyboard.press('Enter')
      await expect.poll(() => coverage.textContent()).toMatch(/covers 6%/)
      await page.keyboard.press('Control+z')
      await expect.poll(() => coverage.textContent()).toMatch(/covers 0%/)
      await page.keyboard.press('Control+Shift+z')
      await expect.poll(() => coverage.textContent()).toMatch(/covers 6%/)
      await page.keyboard.press('i')
      await expect.poll(() => coverage.textContent()).toMatch(/covers 94%/)
      // Enter on Save saves: it doesn't add the shape again (shape keys belong to the canvas).
      await editor.locator('[data-save-layer]').focus()
      await page.keyboard.press('Enter')
      await expect.poll(() => editor.count()).toBe(0)
      const saved = (await calls(page, 'saveLayer'))[0].args
      expect(saved[0]).toBe('mask')
      await expect.poll(() => page.locator('[data-tray-item] [title="Has a mask"]').count()).toBe(1)
      await page.getByRole('textbox', { name: 'Message' }).fill('a lake here')
      await page.keyboard.press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      const sent = (await calls(page, 'send'))[0].args[2] as {
        attachments: { role: string; maskId?: string }[]
      }
      expect(sent.attachments[0]).toMatchObject({
        role: 'edit',
        maskId: expect.stringMatching(/^mask-/)
      })
    } finally {
      await closePage(page)
    }
  })

  it('paints with the mouse, and asks before discarding changes', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await nextAttach(page, ['photo.png'])
      await page.getByRole('button', { name: 'Attach images' }).click()
      await page.locator('[data-tray-item]').hover()
      await page.getByRole('button', { name: /Options for photo/ }).click()
      await page.getByRole('menuitem', { name: /Paint a mask/ }).click()
      const editor = page.locator('[data-mask-editor="mask"]')
      const canvas = editor.locator('[data-mask-canvas]')
      await expect.poll(() => editor.getAttribute('data-ready')).toBe('true')
      const box = (await canvas.boundingBox())!
      await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 8 })
      await page.mouse.up()
      await expect
        .poll(async () =>
          Number(
            /covers (\d+)%/.exec(
              (await editor.locator('[data-mask-coverage]').textContent()) ?? ''
            )?.[1]
          )
        )
        .toBeGreaterThan(0)
      await page.keyboard.press('Escape')
      await expect.poll(() => editor.textContent()).toMatch(/Discard your changes\?/)
      await editor.locator('[data-discard]').click()
      await expect.poll(() => editor.count()).toBe(0)
      expect(await calls(page, 'saveLayer')).toHaveLength(0)
    } finally {
      await closePage(page)
    }
  })
})

describe('image card actions', () => {
  /** A chat with an edited image (gen-2, made from gen-1). */
  async function withImage(page: Page): Promise<void> {
    await page.evaluate(() => {
      const now = Date.now()
      const stub = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
      stub.chats['s-4'] = [
        {
          id: 'u-img',
          sessionId: 's-4',
          role: 'user',
          createdAt: now - 2,
          updatedAt: now - 2,
          status: 'done',
          text: 'make it night'
        },
        {
          id: 'a-img',
          sessionId: 's-4',
          role: 'assistant',
          createdAt: now - 1,
          updatedAt: now - 1,
          status: 'done',
          text: '',
          replyTo: 'u-img',
          items: [{ type: 'image', key: 'k1', at: 0, status: 'done', assetId: 'gen-2' }]
        }
      ]
    })
  }

  it('Edit puts the image in the composer; Variations shows its estimate, then sends', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await withImage(page)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const card = page.locator('[data-image-card="done"]')
      await expect.poll(() => card.count()).toBe(1)
      await card.hover()
      await card.getByRole('button', { name: 'Edit' }).click()
      await expect.poll(() => page.locator('[data-tray-item="gen-2"]').count()).toBe(1)
      expect(await page.locator('[data-tray-item="gen-2"]').textContent()).toContain('Edit')
      await card.hover()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: /Variations/ }).click()
      const dialog = page.locator('[data-image-action="variation"]')
      await expect
        .poll(() => dialog.locator('[data-action-estimate]').textContent())
        .toMatch(/≈ \$0\.02/)
      // A new count: Make waits until the estimate is for that count. The
      // stub holds the estimate while we look, so the check doesn't race it.
      const run = dialog.locator('[data-action-run]')
      await holdEstimates(page)
      await dialog.getByRole('combobox', { name: 'How many' }).click()
      await page.getByRole('option', { name: '10', exact: true }).click()
      expect(await run.textContent()).toContain('Make 10')
      expect(await run.isDisabled()).toBe(true)
      await releaseEstimates(page)
      await expect.poll(() => run.isDisabled()).toBe(false)
      await dialog.getByRole('combobox', { name: 'How many' }).click()
      await page.getByRole('option', { name: '2', exact: true }).click()
      await expect.poll(() => run.isDisabled()).toBe(false)
      await holdEstimates(page)
      await dialog.getByRole('textbox', { name: 'What to vary' }).fill('in winter')
      expect(await run.isDisabled()).toBe(true)
      await releaseEstimates(page)
      await expect.poll(() => run.isDisabled()).toBe(false)
      await run.click()
      await expect.poll(async () => (await calls(page, 'runImageAction')).length).toBe(1)
      const [, action, o] = (await calls(page, 'runImageAction'))[0].args as [
        string,
        { kind: string; sourceId: string },
        { count?: number; note?: string }
      ]
      expect(action).toEqual({ kind: 'variation', sourceId: 'gen-2' })
      // The default from Settings → Edits & references.
      expect(o).toEqual({ count: 2, note: 'in winter' })
    } finally {
      await closePage(page)
    }
  })

  it('Regenerate of a guessed edit shows the source it found and waits for your OK', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await withImage(page)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const card = page.locator('[data-image-card="done"]')
      await expect.poll(() => card.count()).toBe(1)
      await card.hover()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: /Regenerate/ }).click()
      const dialog = page.locator('[data-image-action="regenerate"]')
      const guess = dialog.locator('[data-action-guess="gen-1"]')
      await expect.poll(() => guess.textContent()).toContain('A red fox')
      expect(await guess.locator('img').count()).toBe(1)
      await expect.poll(() => dialog.locator('[data-action-estimate]').textContent()).toMatch(/≈/)
      // The estimate shows, but Regenerate waits for your OK of that image.
      const run = dialog.locator('[data-action-run]')
      expect(await run.isDisabled()).toBe(true)
      await dialog.getByRole('checkbox', { name: /right image/ }).check()
      await expect.poll(() => run.isDisabled()).toBe(false)
      await run.click()
      await expect.poll(async () => (await calls(page, 'runImageAction')).length).toBe(1)
      expect((await calls(page, 'runImageAction'))[0].args[2]).toEqual({ confirmInferred: true })
    } finally {
      await closePage(page)
    }
  })

  it('Regenerate of an image from an endpoint you removed says so, offers a picker, and shows the model you pick (1.9.0, round 2: P2 #5)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { customProvider: true })
    try {
      await withImage(page)
      await page.evaluate(() => {
        const stub = (
          globalThis as unknown as {
            stub: { genImageRef: unknown; removeCustomProvider: () => void }
          }
        ).stub
        stub.genImageRef = { provider: 'custom-1', model: 'my-image' }
        stub.removeCustomProvider()
      })
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const card = page.locator('[data-image-card="done"]')
      await expect.poll(() => card.count()).toBe(1)
      await card.hover()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: /Regenerate/ }).click()
      const dialog = page.locator('[data-image-action="regenerate"]')
      const choose = dialog.locator('[data-regenerate-model]')
      await expect.poll(() => choose.textContent()).toMatch(/my-image isn’t available/)
      // It runs with the model it was made with: that's the one shown.
      expect(await dialog.locator('[data-action-model]').textContent()).toBe('Direct with my-image')
      await choose.locator('[data-model-picker]').click()
      await page.locator('[data-model-option="openai:gpt-image-2.6-sunburst"]').click()
      await expect
        .poll(() => dialog.locator('[data-action-model]').textContent())
        .toMatch(/^Direct with GPT.Image 2\.6 Sunburst \(it was made with my-image\)$/i)
    } finally {
      await closePage(page)
    }
  })

  it('Versions shows the lineage as a tree you can use from the keyboard', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await withImage(page)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const card = page.locator('[data-image-card="done"]')
      await expect.poll(() => card.count()).toBe(1)
      await card.hover()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: /Versions/ }).click()
      const tree = page.getByRole('tree', { name: 'Versions of this image' })
      await expect.poll(() => tree.getByRole('treeitem').count()).toBe(2)
      expect(
        await tree.getByRole('treeitem', { selected: true }).getAttribute('data-lineage-node')
      ).toBe('gen-2')
      // ↑ to the original, Enter picks it.
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('Enter')
      await expect
        .poll(() =>
          tree.getByRole('treeitem', { selected: true }).getAttribute('data-lineage-node')
        )
        .toBe('gen-1')
      await expect.poll(() => page.locator('[data-lineage-info]').textContent()).toMatch(/Original/)
      // ← on the root closes its branch.
      await page.keyboard.press('ArrowLeft')
      await expect.poll(() => tree.getByRole('treeitem').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('the image card favorites and tags; the viewer compares with the version it came from (Phase 8, A6/A7)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await withImage(page)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const card = page.locator('[data-image-card="done"]')
      await expect.poll(() => card.count()).toBe(1)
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
      // Favorite: a toggle button on the card.
      await card.hover()
      const star = card.locator('[data-card-favorite]')
      await star.click()
      await expect.poll(() => star.getAttribute('aria-pressed')).toBe('true')
      await expect
        .poll(async () => (await calls('updateImages')).at(-1))
        .toEqual([['gen-2'], { favorite: true }])
      // Tags: from the card's menu.
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.locator('[data-card-tags]').click()
      const dialog = page.locator('[data-tags-dialog]')
      await dialog.locator('input').fill('poster')
      await dialog.locator('input').press('Enter')
      await expect
        .poll(async () => (await calls('updateImages')).at(-1))
        .toEqual([['gen-2'], { setTags: ['poster'] }])
      await page.keyboard.press('Escape')
      // Compare: the viewer opened on an edit compares it with its original.
      await card.locator('button[aria-label="Open full size"]').first().dispatchEvent('click')
      await page.locator('[data-viewer-compare]').click()
      await expect.poll(() => page.locator('[data-compare-side] img').count()).toBe(2)
    } finally {
      await closePage(page)
    }
  })
})
