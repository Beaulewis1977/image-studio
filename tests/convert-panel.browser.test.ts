// Browser test (Phase 7b): the Convert / Edit panel over the in-memory stub.
// A still is edited (crop, caption) to a still format; an animation's stills
// are extracted; a preview waits in the stub until the test lets it through
// (so nothing races it); presets are saved without their images and applied.
// The panel only ever sends a recipe (data).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('convert-panel-browser')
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

/** The first gallery image (img-1, a 1024 × 1024 PNG), in the panel. */
async function panelForStill(page: Page) {
  await page.locator('[data-main-sidebar]').getByText('Gallery').click()
  const tile = page.locator('[data-gallery-id="img-1"]')
  await tile.click()
  await page.locator('[data-bulk-convert]').click()
  const panel = page.locator('[data-convert-panel]')
  await expect.poll(() => panel.count()).toBe(1)
  return panel
}

/** Open a folded group of settings. */
const group = async (panel: ReturnType<Page['locator']>, name: string) => {
  const g = panel.locator(`[data-convert-group="${name}"]`)
  if ((await g.getAttribute('open')) === null) await g.locator('summary').click()
  return g
}

describe('Convert / Edit', () => {
  it('colour to transparent (Phase 14c): a colour, tolerance and edge in the recipe', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { ffmpeg: 'ready' })
    try {
      const panel = await panelForStill(page)
      const g = await group(panel, 'colorkey')
      await g.getByRole('switch', { name: 'Colour to transparent' }).click()
      await g.getByLabel('Colour to make transparent').fill('#ff00ff')
      await expect.poll(() => g.locator('[data-colorkey-hex]').textContent()).toBe('#ff00ff')
      await panel.getByRole('radio', { name: 'PNG' }).click()
      await panel.locator('[data-convert-run]').click()
      await expect.poll(async () => (await calls(page, 'convertStart')).length).toBe(1)
      const [recipe] = (await calls(page, 'convertStart'))[0].args as [{ steps: unknown[] }]
      expect(recipe.steps).toContainEqual({
        op: 'colorkey',
        color: '#ff00ff',
        similarity: 10,
        blend: 0
      })
    } finally {
      await closePage(page)
    }
  })

  it('a still: still formats only; crop and a caption make the recipe', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { ffmpeg: 'ready' })
    try {
      const panel = await panelForStill(page)
      // Its images come through convertPrepare (an older video's size and
      // length are read first, so the panel's checks use them).
      expect((await calls(page, 'convertPrepare')).length).toBeGreaterThan(0)
      // Still formats, PNG first; no animation settings.
      const formats = panel.getByRole('radiogroup', { name: 'Output format' }).getByRole('radio')
      expect(await formats.allTextContents()).toEqual(['PNG', 'JPEG', 'WebP', 'AVIF'])
      expect(await panel.getByRole('combobox', { name: 'Frames per second' }).count()).toBe(0)
      expect(await panel.locator('[data-convert-group="timing"]').count()).toBe(0)
      await expect
        .poll(() => panel.locator('[data-convert-estimate]').textContent())
        .toMatch(/^about .* · 1024 × 1024$/)
      const shape = await group(panel, 'shape')
      await shape.getByRole('combobox', { name: 'Crop' }).click()
      await page.getByRole('option', { name: '16:9' }).click()
      await expect
        .poll(() => panel.locator('[data-convert-estimate]').textContent())
        .toMatch(/1024 × 576$/)
      const text = await group(panel, 'overlays')
      await text.getByRole('textbox', { name: 'Caption' }).fill('Sale: 50% off')
      await panel.getByRole('radio', { name: 'JPEG' }).click()
      await panel.locator('[data-convert-run]').click()
      await expect.poll(async () => (await calls(page, 'convertStart')).length).toBe(1)
      const [recipe] = (await calls(page, 'convertStart'))[0].args as [Record<string, unknown>]
      expect(recipe).toEqual({
        inputs: ['img-1'],
        steps: [
          { op: 'crop', aspect: '16:9' },
          {
            op: 'caption',
            text: 'Sale: 50% off',
            font: 'segoe',
            sizePct: 8,
            color: '#ffffff',
            position: 'bottom',
            box: false
          }
        ],
        output: { format: 'jpeg', plays: 1 }
      })
    } finally {
      await closePage(page)
    }
  })

  it('a preview waits for the main process, then shows; changing a setting marks it old', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { ffmpeg: 'ready' })
    try {
      const panel = await panelForStill(page)
      await page.evaluate(() => {
        ;(
          globalThis as unknown as { stub: { previewHold: (() => void)[] | null } }
        ).stub.previewHold = []
      })
      await panel.locator('[data-convert-preview-run]').click()
      await expect
        .poll(() => panel.locator('[data-convert-preview-run]').textContent())
        .toMatch(/Making a preview…/)
      expect(await panel.locator('[data-convert-preview]').count()).toBe(0)
      const [args] = (await calls(page, 'convertPreview'))[0].args as [
        { recipe: Record<string, unknown>; id: string }
      ]
      expect(args.recipe).toEqual({
        inputs: ['img-1'],
        steps: [],
        output: { format: 'png', plays: 1 }
      })
      // Let it through.
      await page.evaluate(() => {
        const s = (globalThis as unknown as { stub: { previewHold: (() => void)[] | null } }).stub
        for (const go of s.previewHold ?? []) go()
        s.previewHold = null
      })
      await expect
        .poll(() => panel.locator('[data-convert-preview]').getAttribute('data-convert-preview'))
        .toBe('current')
      await expect
        .poll(() => panel.locator('[data-convert-estimate]').textContent())
        .toMatch(/\(from the preview\)$/)
      const look = await group(panel, 'look')
      await look.getByRole('switch', { name: 'Black and white' }).click()
      await expect
        .poll(() => panel.locator('[data-convert-preview]').getAttribute('data-convert-preview'))
        .toBe('old')
      expect(await panel.textContent()).toMatch(/The preview is of earlier settings/)
    } finally {
      await closePage(page)
    }
  })

  it('presets: saved without images or trim, applied in another panel', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { ffmpeg: 'ready' })
    try {
      let panel = await panelForStill(page)
      const shape = await group(panel, 'shape')
      await shape.getByRole('combobox', { name: 'Rotate' }).click()
      await page.getByRole('option', { name: '90° right' }).click()
      await panel.getByRole('radio', { name: 'WebP' }).click()
      await panel.locator('[data-convert-presets]').click()
      await page.getByRole('textbox', { name: 'Preset name' }).fill('Turned WebP')
      await page.getByRole('button', { name: 'Save', exact: true }).click()
      await expect.poll(async () => (await calls(page, 'saveConvertPreset')).length).toBe(1)
      const [saved] = (await calls(page, 'saveConvertPreset'))[0].args as [
        { name: string; recipe: Record<string, unknown> }
      ]
      expect(saved).toEqual({
        name: 'Turned WebP',
        recipe: {
          steps: [{ op: 'rotate', deg: 90 }],
          output: { format: 'webp-still', plays: 1, quality: 80, lossless: false }
        }
      })
      await page.keyboard.press('Escape')
      await panel.getByRole('button', { name: 'Cancel' }).click()
      await expect.poll(() => panel.count()).toBe(0)
      // A new panel: the preset applies its settings.
      await page.locator('[data-bulk-convert]').click()
      panel = page.locator('[data-convert-panel]')
      await panel.locator('[data-convert-presets]').click()
      await page.locator('[data-convert-preset="Turned WebP"]').click()
      await page.keyboard.press('Escape')
      await panel.locator('[data-convert-run]').click()
      await expect.poll(async () => (await calls(page, 'convertStart')).length).toBe(1)
      const [recipe] = (await calls(page, 'convertStart'))[0].args as [Record<string, unknown>]
      expect(recipe).toMatchObject({
        inputs: ['img-1'],
        steps: [{ op: 'rotate', deg: 90 }],
        output: { format: 'webp-still' }
      })
      // Delete moves it to the Trash.
      await panel.locator('[data-convert-presets]').click()
      await page.getByRole('button', { name: 'Move “Turned WebP” to the Trash' }).click()
      await expect.poll(async () => (await calls(page, 'trashConvertPreset')).length).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('an animation: extract stills (frames, a contact sheet), and timing for an animation', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { ffmpeg: 'ready' })
    try {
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
            text: 'a kite'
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
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const card = page.locator('[data-image-card="done"]').first()
      await card.hover()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.getByRole('menuitem', { name: /Convert…/ }).click()
      const panel = page.locator('[data-convert-panel]')
      await expect.poll(() => panel.count()).toBe(1)
      // An animation: timing, and a boomerang.
      const timing = await group(panel, 'timing')
      await timing.getByRole('radio', { name: 'Boomerang' }).click()
      await expect
        .poll(() => panel.locator('[data-convert-estimate]').textContent())
        .toMatch(/· 3\.60 s ·/)
      // Extract: stills, the contact sheet.
      await panel.getByRole('radio', { name: 'Extract stills' }).click()
      expect(await panel.locator('[data-convert-group="timing"]').count()).toBe(0)
      await panel.getByRole('radio', { name: 'Contact sheet' }).click()
      await panel.locator('[data-convert-run]').click()
      await expect.poll(async () => (await calls(page, 'convertStart')).length).toBe(1)
      const [recipe] = (await calls(page, 'convertStart'))[0].args as [Record<string, unknown>]
      expect(recipe).toEqual({
        inputs: ['anim-1'],
        // A still has no timing: the boomerang is left out.
        steps: [],
        output: { format: 'png', plays: 1, pick: { mode: 'sheet', cols: 4, rows: 3 } }
      })
    } finally {
      await closePage(page)
    }
  })
})

describe('Animate SVG (composer)', () => {
  it('the toggle sends the next message as "Animate SVG", with its worst case and a cheaper model', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.locator('[data-animate-toggle]').click()
      const chip = page.locator('[data-animate-chip]')
      await expect
        .poll(() => chip.textContent())
        .toMatch(/Animate SVG \(from your description\) · up to \$1\.60 in text tokens/)
      await page.locator('[data-animate-cheaper]').click()
      await page.getByRole('textbox', { name: 'Message' }).fill('A spinning star')
      await page.keyboard.press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      const [, , o] = (await calls(page, 'send'))[0].args as [
        string,
        string,
        Record<string, unknown>
      ]
      expect(o).toMatchObject({
        animate: { sourceId: null },
        chatModel: { provider: 'openai', model: 'gpt-6.2-astra' }
      })
      // For that message only.
      await expect.poll(() => chip.count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })
})
