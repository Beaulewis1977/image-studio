// Browser test (1.14.0) over the in-memory stub: Create → "Code drawing
// (SVG)", "Change this drawing…", View code (text, never run) and an SVG
// that's too complex to preview.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Locator, Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'
import type { StubOptions } from './browser/types'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('code-drawing-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Call = { name: string; args: unknown[] }
type Stub = { stub: { calls: Call[] }; __ran?: number }
const calls = (page: Page, name: string): Promise<unknown[][]> =>
  page.evaluate(
    (n) =>
      (globalThis as unknown as Stub).stub.calls.filter((c) => c.name === n).map((c) => c.args),
    name
  )
const lastSent = async (page: Page): Promise<Record<string, unknown> | undefined> =>
  (await calls(page, 'send')).at(-1)?.[2] as Record<string, unknown> | undefined

async function inChat(
  opts: StubOptions,
  test: (page: Page, composer: Locator, create: Locator) => Promise<void>
): Promise<void> {
  const page = await openApp(h!, opts)
  try {
    await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
    const composer = page.locator('[data-composer]')
    await test(page, composer, composer.locator('[data-model-picker="image+video"]'))
  } finally {
    await closePage(page)
  }
}
const send = async (page: Page, composer: Locator, text: string): Promise<void> => {
  const before = (await calls(page, 'send')).length
  await composer.locator('textarea').fill(text)
  await composer.locator('textarea').press('Control+Enter')
  await expect.poll(async () => (await calls(page, 'send')).length).toBe(before + 1)
}

describe('Create → Code drawing', () => {
  it('one row turns it on for the chat; picking an image model turns it off', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    await inChat({}, async (page, composer, create) => {
      const model = await create.textContent()
      await create.click()
      // Found by searching too.
      await page.getByLabel('Search models').fill('svg')
      await page.locator('[data-code-drawing]').click()
      await expect.poll(() => create.textContent()).toBe('Create model: Code drawing (SVG)')
      expect((await calls(page, 'setSessionOptions')).at(-1)).toEqual([
        's-3',
        { codeDrawing: true }
      ])
      // The image model's options and Animate SVG aren't for it.
      expect(await composer.getByRole('button', { name: 'Options', exact: true }).count()).toBe(0)
      expect(await composer.locator('[data-animate-toggle]').count()).toBe(0)
      await send(page, composer, 'Draw a sunny beach')
      expect(await lastSent(page)).toMatchObject({ mode: 'chat', codeDrawing: true })
      expect(await lastSent(page)).not.toHaveProperty('drawFrom')
      // It stays for the next message.
      expect(await create.textContent()).toBe('Create model: Code drawing (SVG)')
      // Direct mode uses the image model: no row there, and its own name shows.
      await composer.getByRole('radio', { name: 'Direct' }).click()
      await expect.poll(() => create.textContent()).toBe(model)
      await create.click()
      expect(await page.locator('[data-code-drawing]').count()).toBe(0)
      await page.keyboard.press('Escape')
      await composer.getByRole('radio', { name: 'Chat', exact: true }).click()
      await create.click()
      expect(await page.locator('[data-code-drawing]').getAttribute('aria-selected')).toBe('true')
      await page.locator('[data-model-option]').first().click()
      await expect.poll(() => create.textContent()).not.toMatch(/Code drawing/)
      await send(page, composer, 'A photo of a beach')
      expect(await lastSent(page)).toMatchObject({ codeDrawing: false })
    })
  })

  it('“Change this drawing…” turns it on with that drawing, for one message', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    await inChat({ codeDrawing: 'ok' }, async (page, composer, create) => {
      const card = page.locator('[data-message-id="m-a9"]')
      await card.locator('[data-image-card="done"]').hover()
      await card.getByRole('button', { name: 'Change this drawing' }).click()
      await expect.poll(() => create.textContent()).toMatch(/Code drawing \(SVG\)$/)
      expect(await composer.locator('[data-draw-chip]').textContent()).toBe(
        'Change this drawing: Sunny beach'
      )
      await send(page, composer, 'Make the sun bigger')
      expect(await lastSent(page)).toMatchObject({ codeDrawing: true, drawFrom: 'draw-1' })
      await expect.poll(() => composer.locator('[data-draw-chip]').count()).toBe(0)
      await send(page, composer, 'And the sky darker')
      expect(await lastSent(page)).not.toHaveProperty('drawFrom')
    })
  })
})

describe('Animate while Create is Code drawing', () => {
  it('isn’t available: the card’s item is off with a hint, and a message never carries both', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    await inChat({ codeDrawing: 'ok' }, async (page, composer, create) => {
      const card = page.locator('[data-message-id="m-a9"]')
      const menu = page.locator('[data-image-menu]')
      const openMenu = async (): Promise<void> => {
        await card.locator('[data-image-card="done"]').hover()
        await card.getByRole('button', { name: 'More actions' }).click()
      }
      // An image model is picked: Animate goes to the composer.
      await openMenu()
      expect(await menu.locator('[data-animate-hint]').count()).toBe(0)
      await menu.locator('[data-card-animate]').click()
      await expect.poll(() => composer.locator('[data-animate-chip]').count()).toBe(1)
      // Code drawing picked after it: the chip becomes the hint, and only the drawing goes.
      await create.click()
      await page.locator('[data-code-drawing]').click()
      await expect
        .poll(() => composer.locator('[data-animate-blocked]').textContent())
        .toMatch(/isn’t available while Create is Code drawing.*make the sun spin/)
      expect(await composer.locator('[data-animate-chip]').count()).toBe(0)
      await send(page, composer, 'Make the sun spin')
      expect(await lastSent(page)).toMatchObject({ codeDrawing: true })
      expect(await lastSent(page)).not.toHaveProperty('animate')
      await expect.poll(() => composer.locator('[data-animate-blocked]').count()).toBe(0)
      const estimates = await calls(page, 'estimate')
      expect(
        estimates
          .map((a) => a[1] as Record<string, unknown>)
          .filter((d) => d.codeDrawing && d.animate)
      ).toEqual([])
      await openMenu()
      expect(await menu.locator('[data-card-animate]').getAttribute('aria-disabled')).toBe('true')
      expect(await menu.locator('[data-animate-hint]').textContent()).toMatch(/make the sun spin/)
    })
  })
})

describe('a code drawing’s card', () => {
  it('has no image-model actions; View code shows text that never runs', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    await inChat({ codeDrawing: 'ok' }, async (page) => {
      const reply = page.locator('[data-message-id="m-a9"]')
      expect(await reply.locator('[data-too-complex]').count()).toBe(0)
      // No Regenerate under the message (no image model made it).
      expect(await reply.getByRole('button', { name: 'Regenerate' }).count()).toBe(0)
      await reply.locator('[data-image-card="done"]').hover()
      await reply.getByRole('button', { name: 'More actions' }).click()
      const menu = page.locator('[data-image-menu]')
      const names = await menu.getByRole('menuitem').allTextContents()
      for (const gone of [
        /Mask edit/,
        /Mark up/,
        /Variations/,
        /Regenerate/,
        /Remove background/,
        /reference/
      ])
        expect(names.filter((n) => gone.test(n))).toEqual([])
      expect(names.join('|')).toMatch(
        /Change this drawing….*Animate….*View code.*Save for print….*Convert/
      )
      await menu.locator('[data-card-code]').click()
      const dialog = page.locator('[data-svg-code]')
      await expect
        .poll(() => dialog.locator('pre').textContent())
        .toMatch(/<script>window\.__ran = 1/)
      expect(await dialog.locator('pre *').count()).toBe(0)
      expect(await page.evaluate(() => (globalThis as unknown as Stub).__ran)).toBeUndefined()
      await dialog.getByRole('button', { name: 'Copy code' }).click()
      await expect.poll(() => calls(page, 'copyText')).toHaveLength(1)
    })
  })

  it('an animated one starts paused with reduce motion on (its still picture), and plays', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    await inChat({ codeDrawing: 'moving' }, async (page) => {
      const card = page.locator('[data-message-id="m-a9"] [data-image-card="done"]')
      const img = card.locator('img[data-anim]')
      expect(await img.getAttribute('data-anim')).toBe('paused')
      expect(await img.getAttribute('src')).toMatch(/draw-1\/thumb-512/)
      await card.getByRole('button', { name: 'Play animation' }).click()
      await expect.poll(() => img.getAttribute('data-anim')).toBe('playing')
      expect(await img.getAttribute('src')).toMatch(/draw-1$/)
    })
  })

  it('one from before 1.14.0 shows its still picture until it’s known to move, then can be played', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    await inChat({ codeDrawing: 'unchecked' }, async (page) => {
      const card = page.locator('[data-message-id="m-a9"] [data-image-card="done"]')
      // No picture is served here: the viewer isn't told that it failed.
      await page.evaluate(() => {
        type Heard = { target: { tagName?: string }; stopImmediatePropagation(): void }
        const w = globalThis as unknown as {
          addEventListener(type: string, on: (e: Heard) => void, capture: boolean): void
        }
        w.addEventListener(
          'error',
          (e) => e.target.tagName === 'IMG' && e.stopImmediatePropagation(),
          true
        )
      })
      // Full size (the viewer): the still one too, never the SVG itself.
      await card.hover()
      await card.getByRole('button', { name: 'Open full size' }).last().click()
      const viewer = page.getByRole('dialog')
      const big = viewer.locator('img[alt="Draw a sunny beach"]')
      expect(await big.getAttribute('src')).toMatch(/draw-1\/thumb-512$/)
      expect(await viewer.locator('[data-anim-toggle]').count()).toBe(0)
      // Its picture came, and it was checked on the way: it moves.
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: { drawChecked?: boolean } }).stub.drawChecked = true
      })
      await big.dispatchEvent('load')
      await expect
        .poll(() => viewer.locator('img[data-anim]').getAttribute('data-anim'))
        .toBe('paused')
      await page.keyboard.press('Escape')
      const img = card.locator('img').first()
      expect(await img.getAttribute('src')).toMatch(/draw-1\/thumb-512$/)
      expect(await card.locator('[data-anim-toggle]').count()).toBe(0)
      await img.dispatchEvent('load')
      await expect
        .poll(() => card.locator('[data-anim-toggle]').getAttribute('data-anim-toggle'))
        .toBe('paused')
    })
  })

  it('too complex to preview: says so, with View code and Show in folder', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    await inChat({ codeDrawing: 'heavy' }, async (page) => {
      const line = page.locator('[data-message-id="m-a9"] [data-too-complex]')
      await expect.poll(() => line.textContent()).toMatch(/^Too complex to preview/)
      // Its notice doesn't move: nothing to pause.
      expect(await page.locator('[data-message-id="m-a9"] [data-anim-toggle]').count()).toBe(0)
      await line.getByRole('button', { name: 'Show in folder' }).click()
      await expect.poll(() => calls(page, 'showImageInFolder')).toEqual([['draw-1']])
      await line.getByRole('button', { name: 'View code' }).click()
      await expect.poll(() => page.locator('[data-svg-code] pre').count()).toBe(1)
    })
  })
})
