// Browser test: the chat screen over the in-memory stub — sending from Home
// makes a chat and streams the reply; messages sent while a reply streams
// wait in the queue ("Stop and send now"); an interrupted reply has Retry,
// which warns before it may charge again; the two pickers group models by
// provider (with the fake second provider), with Image and Video tabs.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('chat-browser')
})
afterAll(async () => {
  await stopApp(h)
})

describe('chat screen', () => {
  it('sending from Home makes a chat and streams the reply, with its estimate shown first', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const box = page.getByRole('textbox', { name: 'Message' })
      await box.fill('A paper boat on a pond')
      await expect.poll(() => page.locator('[data-estimate]').textContent()).toMatch(/≈ \$0\.05/)
      await page.keyboard.press('Control+Enter')
      await expect.poll(() => page.locator('[data-chat]').count()).toBe(1)
      await expect
        .poll(() => page.locator('[data-message="assistant"][data-status="done"]').count())
        .toBe(1)
      expect(await page.locator('[data-message="user"]').textContent()).toContain(
        'A paper boat on a pond'
      )
      expect(await page.locator('main h1').textContent()).toMatch(/A paper boat/)
    } finally {
      await closePage(page)
    }
  })

  it('queues messages while a reply streams; “Stop and send now” sends one at once', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { slowReplies: true })
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const box = page.getByRole('textbox', { name: 'Message' })
      await box.fill('first')
      await page.keyboard.press('Control+Enter')
      await expect.poll(() => page.getByRole('button', { name: 'Queue message' }).count()).toBe(1)
      await box.fill('second')
      await page.keyboard.press('Control+Enter')
      await box.fill('third')
      await page.keyboard.press('Control+Enter')
      await expect.poll(() => page.locator('[data-queue] [data-queued]').count()).toBe(2)
      // The sidebar shows this chat is working.
      expect(await page.locator('[data-main-sidebar] [data-activity="busy"]').count()).toBe(1)
      await page
        .locator('[data-queue] li')
        .nth(1)
        .getByRole('button', { name: 'Stop and send now' })
        .click()
      await expect
        .poll(() => page.locator('[data-message="assistant"][data-status="stopped"]').count())
        .toBe(1)
      await expect
        .poll(() => page.locator('[data-message="user"] [data-user-text]').nth(1).textContent())
        .toBe('third')
      // When everything's done the queue is empty.
      await expect.poll(() => page.locator('[data-queue]').count(), { timeout: 20_000 }).toBe(0)
      expect(
        await page.locator('[data-message="user"] [data-user-text]').allTextContents()
      ).toEqual(['first', 'third', 'second'])
    } finally {
      await closePage(page)
    }
  })

  it('an unsent draft stays with its chat (it doesn’t follow you, and it’s there when you come back)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const sidebar = page.locator('[data-main-sidebar]')
      const box = page.getByRole('textbox', { name: 'Message' })
      await sidebar.getByText('Isometric city block').click()
      await box.fill('a draft for the city')
      await sidebar.getByText('Cozy reading nook').click()
      await expect.poll(() => page.locator('main h1').textContent()).toMatch(/Cozy reading nook/)
      expect(await box.inputValue()).toBe('')
      await sidebar.getByText('Isometric city block').click()
      await expect.poll(() => box.inputValue()).toBe('a draft for the city')
    } finally {
      await closePage(page)
    }
  })

  it('an interrupted reply keeps its text and offers Retry, which warns it may charge again', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      const interrupted = page.locator('[data-message="assistant"][data-status="interrupted"]')
      await expect.poll(() => interrupted.textContent()).toContain('warm, quiet nook')
      await interrupted.getByRole('button', { name: 'Retry' }).click()
      await expect
        .poll(() => page.locator('[data-retry-confirm]').textContent())
        .toMatch(/may already have been charged/)
      await page.getByRole('button', { name: 'Retry anyway' }).click()
      await expect
        .poll(() => page.locator('[data-message="assistant"][data-status="done"]').count())
        .toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('the pickers group models by provider, with Image and Video tabs, and third-party labels', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fakeProviders: true })
    try {
      await page.locator('[data-composer] [data-model-picker="image+video"]').click()
      const groups = page.locator('[data-picker-group]')
      await expect
        .poll(() =>
          groups.evaluateAll((els) => els.map((e) => e.getAttribute('data-picker-group')))
        )
        .toEqual(['provider:openai', 'provider:fakeco'])
      expect(
        await page.locator('[data-model-option="fakeco:fakeco-image-pro"]').textContent()
      ).toContain('Third-party')
      await page.getByRole('tab', { name: 'Video' }).click()
      await expect
        .poll(() => page.locator('[data-model-option="fakeco:fakeco-video-1"]').count())
        .toBe(1)
      await page.locator('[data-model-option="fakeco:fakeco-video-1"]').click()
      // Picking a video model never changes the image model (or the chat model).
      await expect
        .poll(() => page.locator('[data-composer] [data-model-picker="image+video"]').textContent())
        .toMatch(/GPT-Image 2\.6 Sunburst · Fakeco Video 1/)
      expect(
        await page.locator('[data-composer] [data-model-picker="chat"]').textContent()
      ).toMatch(/GPT-6\.2 Sol/)
      // Search, in the chat picker.
      await page.locator('[data-composer] [data-model-picker="chat"]').click()
      await page.getByRole('textbox', { name: 'Search models' }).fill('fakeco')
      await expect.poll(() => page.locator('[data-model-option]').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })
})
