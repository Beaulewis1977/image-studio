// Browser test (Phase 7): animations play with a Pause / Play button and
// start paused with reduce motion on; the gallery's Animated filter. Over
// the in-memory stub (fake data only).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('animation-browser')
})
afterAll(async () => {
  await stopApp(h)
})

/** A chat (s-4) whose reply has an animated GIF (anim-1). */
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

describe('playing animations', () => {
  it('plays, with a Pause button that shows a still; reduce motion starts it paused', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      await withGif(page)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      // The GIF's own card (its MP4 conversion has one under it).
      const card = page.locator('[data-image-card="done"]').first()
      await expect.poll(() => card.locator('[data-anim]').getAttribute('data-anim')).toBe('playing')
      expect(await card.locator('img').getAttribute('src')).toBe('studio-asset://anim-1')
      await card.getByRole('button', { name: 'Pause animation' }).click()
      await expect.poll(() => card.locator('[data-anim]').getAttribute('data-anim')).toBe('paused')
      // The frame can't be drawn here (a cross-origin image): the still thumbnail.
      expect(await card.locator('img').getAttribute('src')).toBe('studio-asset://anim-1/thumb-512')
      await card.getByRole('button', { name: 'Play animation' }).click()
      await expect.poll(() => card.locator('[data-anim]').getAttribute('data-anim')).toBe('playing')
      // The full-size viewer plays it too, with its own button.
      // (The test image doesn't load, so the card is tiny and its Pause button
      // covers it: the click goes to the card's own button.)
      await card.locator('button[aria-label="Open full size"]').first().dispatchEvent('click')
      const viewer = page.getByRole('dialog')
      await expect.poll(() => viewer.count()).toBe(1)
      await expect
        .poll(() => viewer.getByRole('button', { name: 'Pause animation' }).count())
        .toBe(1)
      // Its MP4 conversion, picked in the versions: a video with its own controls.
      await viewer.locator('[data-lineage-node="anim-9"]').click()
      await expect.poll(() => viewer.locator('video[data-anim]').count()).toBe(1)
      expect(await viewer.getByRole('button', { name: /(Pause|Play) animation/ }).count()).toBe(1)
      // Compare with the version it came from: the MP4 is a playing video
      // (not a broken picture), beside the GIF as an image.
      await page.locator('[data-viewer-compare]').click()
      const side = page.locator('[data-compare-side]')
      await expect.poll(() => side.locator('video[data-compare-video]').count()).toBe(1)
      expect(await side.locator('img').count()).toBe(1)
      const video = side.locator('video')
      expect(await video.getAttribute('src')).toBe('studio-asset://anim-9')
      expect(
        await video.evaluate(
          (v) =>
            (
              v as unknown as {
                autoplay: boolean
                muted: boolean
                loop: boolean
                controls: boolean
              }
            ).autoplay
        )
      ).toBe(true)
      expect(await video.getAttribute('controls')).not.toBeNull()
      await page.keyboard.press('Escape')
      await expect.poll(() => page.locator('[data-compare-side]').count()).toBe(0)
      await viewer.locator('[data-lineage-node="anim-1"]').click()
      await expect.poll(() => viewer.locator('img[data-anim]').count()).toBe(1)
      await page.keyboard.press('Escape')
      // Reduce motion turned on: it stops.
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect.poll(() => card.locator('[data-anim]').getAttribute('data-anim')).toBe('paused')
    } finally {
      await closePage(page)
    }
  })

  it('with reduce motion on, an animation starts paused', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await withGif(page)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      // The GIF's own card (its MP4 conversion has one under it).
      const card = page.locator('[data-image-card="done"]').first()
      await expect.poll(() => card.locator('[data-anim]').getAttribute('data-anim')).toBe('paused')
      expect(await card.getByRole('button', { name: 'Play animation' }).count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })
})

describe('the viewer on a phone-sized screen', () => {
  it('puts the versions above the picture, which gets the whole width', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await withGif(page)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const card = page.locator('[data-image-card="done"]').first()
      await card.waitFor()
      await page.setViewportSize({ width: 390, height: 844 })
      await card.locator('button[aria-label="Open full size"]').first().dispatchEvent('click')
      const viewer = page.getByRole('dialog')
      const versions = viewer.locator('[data-viewer-versions]')
      await versions.waitFor()
      // Measured once the dialog has finished opening: its zoom-in animation
      // scales everything at first (a measurement mid-animation once failed).
      await viewer.evaluate((el) =>
        Promise.all(
          (
            el as unknown as {
              getAnimations(o: { subtree: boolean }): { finished: Promise<unknown> }[]
            }
          )
            .getAnimations({ subtree: true })
            .map((a) => a.finished)
        )
      )
      const v = (await versions.boundingBox())!
      const picture = (await viewer.locator('[data-viewer-stage]').boundingBox())!
      // The picture fills the width under the versions (it was a ~110 px strip beside them).
      expect(picture.width).toBeGreaterThan(330)
      expect(picture.y).toBeGreaterThanOrEqual(v.y + v.height - 1)
      expect(picture.height).toBeGreaterThan(400)
      await page.keyboard.press('Escape')
    } finally {
      await closePage(page)
    }
  })
})

describe('conversions in the chat', () => {
  it('show under their image with the card menu; Versions saves a copy and shows it in the gallery', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await withGif(page)
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const under = page.locator('[data-image-family] [data-conversions]')
      await expect.poll(() => under.locator('[data-image-card="done"]').count()).toBe(1)
      const mp4 = under.locator('[data-image-card="done"]')
      await expect
        .poll(() => mp4.locator('[data-image-made]').textContent())
        .toBe('Converted to MP4 (H.264) on this PC (free)')
      expect(await mp4.locator('video').count()).toBe(1)
      // A video card always has the player's controls (PR #28 review, P3).
      expect(await mp4.locator('video').getAttribute('controls')).not.toBeNull()
      // A video can't go to an image model, or onto the clipboard as a picture.
      await mp4.hover()
      expect(await mp4.getByRole('button', { name: 'Edit' }).count()).toBe(0)
      expect(await mp4.getByRole('button', { name: 'Copy image' }).count()).toBe(0)
      await mp4.getByRole('button', { name: 'More actions' }).click()
      const menu = page.locator('[data-image-menu]')
      await expect.poll(() => menu.count()).toBe(1)
      for (const name of [/Save a copy/, /Show in gallery/, /Versions/, /Rename/, /Convert…/])
        expect(await menu.getByRole('menuitem', { name }).count()).toBe(1)
      for (const name of [/Mask edit/, /Variations/, /Regenerate/, /Use as reference/])
        expect(await menu.getByRole('menuitem', { name }).count()).toBe(0)
      // Versions: the picked version can be saved, and found in the gallery.
      await menu.getByRole('menuitem', { name: /Versions/ }).click()
      const dialog = page.locator('[data-lineage-dialog]')
      await expect.poll(() => dialog.locator('video').count()).toBe(1)
      const actions = dialog.locator('[data-lineage-actions]')
      await actions.getByRole('button', { name: 'Save a copy…' }).click()
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (globalThis as unknown as { stub: { calls: { name: string }[] } }).stub.calls.filter(
                (c) => c.name === 'saveImageCopy'
              ).length
          )
        )
        .toBe(1)
      await dialog.locator('[data-lineage-node="anim-1"]').click()
      await expect.poll(() => dialog.locator('video').count()).toBe(0)
      await actions.getByRole('button', { name: 'Show in gallery' }).click()
      await expect.poll(() => dialog.count()).toBe(0)
      await expect.poll(() => page.locator('[data-gallery-grid]').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })
})

describe('the gallery', () => {
  it('Animated shows only animations; their tiles stay still with a GIF pill', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const g = (
          globalThis as unknown as {
            stub: { gallery: { images: Record<string, unknown>[] } }
          }
        ).stub.gallery
        const first = g.images[0]
        g.images.push({
          ...first,
          id: 'img-anim',
          name: 'kite loop',
          format: 'gif',
          mime: 'image/gif',
          animated: true,
          frames: 9,
          durationMs: 1800,
          createdAt: Date.now()
        })
      })
      await page.locator('[data-main-sidebar]').getByText('Gallery').click()
      const toggle = page.getByRole('button', { name: /Animated/ })
      await expect.poll(() => toggle.count()).toBe(1)
      await toggle.click()
      await expect.poll(() => page.locator('[data-gallery-id]').count()).toBe(1)
      const tile = page.locator('[data-gallery-id]')
      expect(await tile.textContent()).toContain('GIF')
      // A still thumbnail, never the moving file.
      expect(
        await tile.locator('img[src^="studio-asset://img-anim/thumb-"], [data-anim]').count()
      ).toBeLessThanOrEqual(1)
      expect(await tile.locator('[data-anim]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })
})
