// Browser test (Phase 14c) over the in-memory stub: print sizes in Settings
// and the composer's Print size, Save for print from an image card (the
// "Keep both" question, Open, Show in folder), and the viewer's print guides
// and backgrounds. Race-free: Save for print waits in the stub until the test
// lets it through.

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
  h = await startApp('print-browser')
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

const CARD = {
  id: 'ezra',
  name: 'Ezra card',
  unit: 'mm',
  width: 69_000,
  height: 94_000,
  ppi: 300,
  bleed: 3_000,
  safeInset: 3_000,
  corner: 3_500
}

/** A chat (s-4) with one image made for the Ezra card at 300 PPI. */
async function seedCard(page: Page): Promise<void> {
  await page.evaluate((card) => {
    const now = Date.now()
    const stub = (
      globalThis as unknown as {
        stub: { chats: Record<string, unknown[]>; gallery: { images: unknown[] } }
      }
    ).stub
    stub.gallery.images.push({
      id: 'img-card',
      path: 'C:\\Users\\alex\\Pictures\\Image Studio\\card.png',
      name: 'card 046',
      format: 'png',
      mime: 'image/png',
      width: 816,
      height: 1120,
      prompt: 'A card frame',
      imageRef: { provider: 'openai', model: 'gpt-image-2.6-flare' },
      options: { size: '816x1120', quality: 'low', format: 'png' },
      sessionId: 's-4',
      messageId: 'a-card',
      createdAt: now,
      print: card
    })
    stub.chats['s-4'] = [
      {
        id: 'u-card',
        sessionId: 's-4',
        role: 'user',
        createdAt: now - 2,
        updatedAt: now - 2,
        status: 'done',
        text: 'A card frame'
      },
      {
        id: 'a-card',
        sessionId: 's-4',
        role: 'assistant',
        createdAt: now - 1,
        updatedAt: now - 1,
        status: 'done',
        text: 'Here it is.',
        replyTo: 'u-card',
        items: [{ type: 'image', key: 'k-card', at: 0, status: 'done', assetId: 'img-card' }]
      }
    ]
  }, CARD)
  await page.locator('[data-main-sidebar] [data-sidebar-row="pinned:s-4"] [data-row-main]').click()
}

const card = (page: Page) =>
  page
    .locator('[data-image-card]')
    .filter({ has: page.locator('img') })
    .first()

describe('print sizes', () => {
  it('adds the starters in Settings, then Print size sets the size (never the prompt)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('Control+,')
      await settingsArrived(page)
      const list = page.locator('[data-print-sizes]')
      await list.waitFor()
      await list.getByRole('button', { name: 'Add starter print sizes' }).click()
      await expect.poll(() => list.locator('[data-print-size]').count()).toBe(6)
      expect(
        await list.locator('[data-print-size="Trading card 63×88 mm + 3 mm bleed"]').textContent()
      ).toContain('69 × 94 mm · 600 PPI · 1630 × 2220 px')
      // Again: nothing more (names in use).
      await list.getByRole('button', { name: 'Add starter print sizes' }).click()
      await expect.poll(() => list.locator('[data-print-size]').count()).toBe(6)

      // Back to the chats.
      await page.keyboard.press('Alt+ArrowLeft')
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.getByRole('radio', { name: 'Direct' }).click()
      await page.getByRole('button', { name: 'Options' }).click()
      await page.getByRole('combobox', { name: 'Print size' }).click()
      await page.getByRole('option', { name: 'Trading card 63×88 mm + 3 mm bleed' }).click()
      await expect
        .poll(() => page.locator('[data-print-line]').textContent())
        .toBe('1630 × 2220 px · 69 × 94 mm · 600 PPI → makes 1632 × 2224')
      await page.keyboard.press('Escape')
      const box = page.getByRole('textbox', { name: 'Message' })
      await box.fill('a card frame')
      await box.press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      const [, text, sent] = (await calls(page, 'send'))[0].args as [
        string,
        string,
        { image: { size: string }; print?: { name: string; ppi: number } }
      ]
      expect(text).toBe('a card frame')
      expect(sent.image.size).toBe('1632x2224')
      expect(sent.print).toMatchObject({ name: 'Trading card 63×88 mm + 3 mm bleed', ppi: 600 })
      // None is saved with the chat as an explicit null (a project default never comes back).
      await page.getByRole('button', { name: 'Options' }).click()
      await page.getByRole('combobox', { name: 'Print size' }).click()
      await page.getByRole('option', { name: 'None' }).click()
      await expect
        .poll(async () => (await calls(page, 'setSessionOptions')).at(-1)?.args[1])
        .toHaveProperty('print', null)
    } finally {
      await closePage(page)
    }
  })
})

describe('Save for print', () => {
  it('shows the trim, asks "Keep both" for a taken name, then Open and Show in folder', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seedCard(page)
      await page.evaluate(() => {
        const stub = (
          globalThis as unknown as {
            stub: { printTaken: string[]; printHold: (() => void)[] | null }
          }
        ).stub
        stub.printTaken = ['img-card.png']
        stub.printHold = []
      })
      await card(page).getByRole('button', { name: 'More actions' }).click()
      await page.locator('[data-card-print]').click()
      const dlg = page.getByRole('dialog', { name: 'Save for print' })
      await expect
        .poll(() => dlg.locator('[data-print-item="img-card"]').textContent())
        .toContain('816 × 1120 → 815 × 1110 px at 300 PPI: trims 1 across, 10 down')
      // The print-size picker is always there (it used to go once nothing needed a pick).
      expect(
        await dlg.getByRole('combobox', { name: 'Print size for Save for print' }).count()
      ).toBe(1)
      await dlg.getByRole('button', { name: 'Choose folder and save' }).click()
      await dlg.locator('[data-print-taken]').waitFor()
      expect(await calls(page, 'printSave')).toEqual([])
      await dlg.getByRole('button', { name: 'Keep both' }).click()
      // Held in the stub: the buttons wait.
      await expect.poll(async () => (await calls(page, 'printSave')).length).toBe(1)
      expect(await dlg.getByRole('button', { name: 'Keep both' }).isDisabled()).toBe(true)
      expect((await calls(page, 'printSave'))[0].args[2]).toMatchObject({
        keepBoth: true,
        cropOk: false
      })
      await page.evaluate(() => {
        const stub = (globalThis as unknown as { stub: { printHold: (() => void)[] | null } }).stub
        const held = stub.printHold ?? []
        stub.printHold = null
        for (const r of held) r()
      })
      await dlg.locator('[data-print-done]').waitFor()
      await dlg.getByRole('button', { name: 'Open' }).click()
      await dlg.getByRole('button', { name: 'Show in folder' }).click()
      await expect
        .poll(async () => (await calls(page, 'printOpen')).map((c) => c.args[0]))
        .toEqual(['saved-0'])
      await expect
        .poll(async () => (await calls(page, 'printShow')).map((c) => c.args[0]))
        .toEqual(['saved-0'])
      // A failure is said, never dropped.
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: { printShowFails: string } }).stub.printShowFails =
          'Couldn’t show it'
      })
      await dlg.getByRole('button', { name: 'Show in folder' }).click()
      await dlg.getByText('Couldn’t show it').waitFor()
    } finally {
      await closePage(page)
    }
  })
})

describe('Save for print: another shape', () => {
  it('changing the print size asks for the crop OK again; nothing saves until then', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.keyboard.press('Control+,')
      await settingsArrived(page)
      const list = page.locator('[data-print-sizes]')
      await list.getByRole('button', { name: 'Add starter print sizes' }).click()
      await expect.poll(() => list.locator('[data-print-size]').count()).toBe(6)
      await page.keyboard.press('Alt+ArrowLeft')
      await seedCard(page)
      await page.evaluate(() => {
        const stub = (globalThis as unknown as { stub: { printItems: Record<string, unknown> } })
          .stub
        stub.printItems = {
          'img-card': {
            id: 'img-card',
            name: 'card 046',
            fileName: 'card 046.png',
            from: { width: 816, height: 1120 },
            to: { width: 1800, height: 1200 },
            ppi: 300,
            print: 'Photo',
            how: 'resize',
            factor: 2.21,
            cut: { x: 0, y: 1271 },
            crop: true
          }
        }
      })
      await card(page).getByRole('button', { name: 'More actions' }).click()
      await page.locator('[data-card-print]').click()
      const dlg = page.getByRole('dialog', { name: 'Save for print' })
      const ok = dlg.getByRole('checkbox', { name: 'Cut off part of the image' })
      await ok.click()
      await expect.poll(() => ok.getAttribute('aria-checked')).toBe('true')
      // A taken name: "Keep both" is asked.
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: { printTaken: string[] } }).stub.printTaken = [
          'card 046.png'
        ]
      })
      await dlg.getByRole('button', { name: 'Choose folder and save' }).click()
      const keepBoth = dlg.getByRole('button', { name: 'Keep both' })
      await keepBoth.waitFor()
      expect(await keepBoth.isDisabled()).toBe(false)
      // Another print size, its plan still loading: nothing can be saved.
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: { planHold: (() => void)[] | null } }).stub.planHold = []
      })
      await dlg.getByRole('combobox', { name: 'Print size for Save for print' }).click()
      await page.getByRole('option', { name: 'Sticker 3×3 in' }).click()
      await expect.poll(() => keepBoth.isDisabled()).toBe(true)
      await page.evaluate(() => {
        const stub = (globalThis as unknown as { stub: { planHold: (() => void)[] | null } }).stub
        const held = stub.planHold ?? []
        stub.planHold = null
        for (const r of held) r()
      })
      // Loaded: its crop needs your OK again before anything saves.
      await expect.poll(() => ok.getAttribute('aria-checked')).toBe('false')
      expect(await keepBoth.isDisabled()).toBe(true)
      await ok.click()
      await expect.poll(() => keepBoth.isDisabled()).toBe(false)
    } finally {
      await closePage(page)
    }
  })
})

describe('the viewer', () => {
  it('draws print guides on screen and changes the background', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await seedCard(page)
      await card(page).hover()
      await card(page).getByRole('button', { name: 'Open full size' }).last().click()
      const stage = page.locator('[data-viewer-stage]')
      await stage.waitFor()
      expect(await page.locator('[data-print-guides]').count()).toBe(0)
      await page.getByRole('button', { name: 'Print guides' }).click()
      const src = await page.locator('[data-print-guides]').getAttribute('src')
      const svg = decodeURIComponent(src!.split(',')[1])
      for (const g of ['document', 'trim', 'safe']) expect(svg).toContain(`data-guide="${g}"`)
      expect(svg).toContain('width="816" height="1120"')
      await page.getByRole('button', { name: 'Background: White' }).click()
      expect(await stage.getAttribute('data-viewer-bg')).toBe('#ffffff')
      await page.getByRole('button', { name: 'Background: Black' }).click()
      expect(await stage.getAttribute('data-viewer-bg')).toBe('#000000')
    } finally {
      await closePage(page)
    }
  })
})
