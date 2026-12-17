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

  it('a model that’s refused shows as that, never as the daily cap (1.9.0, round 2)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const stub = (
          globalThis as unknown as { stub: { settings: { models: { hidden: string[] } } } }
        ).stub
        const chat = (
          stub.settings as unknown as { chat: { model: { provider: string; model: string } } }
        ).chat.model
        stub.settings.models.hidden = [`${chat.provider}:${chat.model}`]
      })
      await page.getByRole('textbox', { name: 'Message' }).fill('A paper boat on a pond')
      const est = page.locator('[data-estimate]')
      await expect.poll(() => est.textContent()).toMatch(/· model not available/)
      expect(await est.textContent()).not.toMatch(/daily cap/)
      expect(await est.getAttribute('title')).toMatch(/is hidden or not available/)
    } finally {
      await closePage(page)
    }
  })

  it('a saved SVG author no longer offered shows as itself; picking Default replaces it (1.9.0, round 4)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    type Call = { name: string; args: unknown[] }
    try {
      // Saved by 1.8.4: an SVG author 1.9.0 doesn't offer.
      await page.evaluate(() => {
        const gen = (
          globalThis as unknown as {
            stub: { settings: { generation: { format: string; extras: Record<string, unknown> } } }
          }
        ).stub.settings.generation
        gen.format = 'svg'
        gen.extras = { ...gen.extras, svgModel: 'gpt-6.3-astra' }
      })
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.locator('[data-composer]').getByRole('button', { name: 'Options' }).click()
      const pop = page.locator('[data-options-popover]')
      const author = pop.getByRole('combobox', { name: 'SVG author' })
      // Shown as itself, never as Default.
      await expect.poll(() => author.textContent()).toBe('gpt-6.3-astra (not available)')
      await author.click()
      await page.getByRole('option', { name: 'Default', exact: true }).click()
      await expect.poll(() => author.textContent()).toBe('Default')
      await page.keyboard.press('Escape')
      await page.getByRole('textbox', { name: 'Message' }).fill('a bakery logo')
      await page.keyboard.press('Control+Enter')
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (globalThis as unknown as { stub: { calls: Call[] } }).stub.calls.filter(
                (c) => c.name === 'send'
              ).length
          )
        )
        .toBe(1)
      const sent = await page.evaluate(
        () =>
          (globalThis as unknown as { stub: { calls: Call[] } }).stub.calls.find(
            (c) => c.name === 'send'
          )!.args[2] as { image: { extras: Record<string, unknown> } }
      )
      expect(sent.image.extras.svgModel).toBe('default')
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
      // While it works, the main button is “Send now”; Ctrl+Enter queues.
      await expect.poll(() => page.getByRole('button', { name: 'Send now' }).count()).toBe(1)
      await box.fill('second')
      await page.keyboard.press('Control+Enter')
      await box.fill('third')
      await page.keyboard.press('Control+Enter')
      await expect.poll(() => page.locator('[data-queue] [data-queued]').count()).toBe(2)
      // Queued with Ctrl+Enter: they wait for the reply to finish (it isn't stopped).
      expect(await page.locator('[data-queue] [data-queue-when]').first().textContent()).toBe(
        'Will send when the reply finishes'
      )
      expect(await page.locator('[data-message="assistant"][data-status="stopped"]').count()).toBe(
        0
      )
      // The sidebar shows this chat is working.
      expect(await page.locator('[data-main-sidebar] [data-activity="busy"]').count()).toBe(1)
      // Stopping is only in its own menu, clearly labelled.
      await page.locator('[data-queue] li').nth(1).getByRole('button', { name: 'More' }).click()
      await page.getByRole('menuitem', { name: 'Stop the reply and send this now' }).click()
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

  it('reasoning lives in the Chat picker: pick a model and an effort, the button says so, and the next send carries it', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      const chat = page.locator('[data-composer] [data-model-picker="chat"]')
      await chat.click()
      await page.locator('[data-model-option="openai:gpt-6-luna"]').click()
      await expect
        .poll(() => chat.textContent())
        .toMatch(/^Chat model: Chat: GPT-6 Luna · Default \(Medium\)/)
      // Only GPT-6 Luna's own values, with friendly names.
      await chat.click()
      const row = page.getByRole('radiogroup', { name: 'Reasoning' })
      expect(await row.getByRole('radio').allTextContents()).toEqual([
        'Default (Medium)',
        'None (instant)',
        'Low',
        'Medium',
        'High',
        'Extra high',
        'Max'
      ])
      await row.getByRole('radio', { name: 'Extra high' }).click()
      await expect
        .poll(() => chat.textContent())
        .toMatch(/^Chat model: Chat: GPT-6 Luna · Extra high/)
      await page.keyboard.press('Escape')
      // One place only: not in the options popover.
      await page.getByRole('button', { name: 'Options' }).click()
      expect(await page.locator('[data-options-popover]').textContent()).not.toMatch(/Reasoning/)
      await page.keyboard.press('Escape')
      await page.getByRole('textbox', { name: 'Message' }).fill('a lighthouse at dusk')
      await page.keyboard.press('Control+Enter')
      await expect
        .poll(() =>
          page.evaluate(() =>
            (
              globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } }
            ).stub.calls
              .filter((c) => c.name === 'send')
              .map((c) => c.args[2])
          )
        )
        .toEqual([
          expect.objectContaining({
            reasoningEffort: 'xhigh',
            chatModel: { provider: 'openai', model: 'gpt-6-luna' }
          })
        ])
      // Direct mode has no chat model: it says so instead of hiding it silently.
      await page.getByRole('radio', { name: 'Direct' }).click()
      await expect
        .poll(() => page.locator('[data-direct-hint]').textContent())
        .toMatch(/only for Write the prompt/)
      expect(await chat.count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('a reply with no text says why, and a refused tool call shows “Not charged” (not its estimate)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      // The real-data case: the tool call was refused, then the reply was stopped with no text.
      await page.evaluate(() => {
        const now = Date.now()
        const stub = (globalThis as unknown as { stub: { chats: Record<string, unknown[]> } }).stub
        stub.chats['s-4'] = [
          {
            id: 'u-x',
            sessionId: 's-4',
            role: 'user',
            createdAt: now - 2,
            updatedAt: now - 2,
            status: 'done',
            text: 'make an image of a red bicycle'
          },
          {
            id: 'a-x',
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now - 1,
            updatedAt: now - 1,
            status: 'stopped',
            text: '',
            replyTo: 'u-x',
            items: [
              {
                type: 'tool',
                key: 'call-1',
                at: 0,
                name: 'create_image',
                status: 'failed',
                charged: 'no',
                estimate: { lines: [], usd: 0.0472, unknown: false },
                error: {
                  kind: 'bad_request',
                  title: 'Option not accepted',
                  message: 'GPT-Image 2.5 Sunburst doesn’t accept Complexity.'
                }
              }
            ]
          }
        ]
      })
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await expect
        .poll(() => page.locator('[data-empty-reply]').textContent())
        .toMatch(/Stopped before the chat model wrote a reply/)
      const card = page.locator('[data-tool-card="failed"]')
      expect(await card.textContent()).toMatch(/Not charged \(\$0\)/)
      expect(await card.textContent()).not.toMatch(/≈ \$/)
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
      // The page's clock, so the Retry card's OK can be pressed once its guard is over (1.10.2).
      await page.clock.install()
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      const interrupted = page.locator('[data-message="assistant"][data-status="interrupted"]')
      await expect.poll(() => interrupted.textContent()).toContain('warm, quiet nook')
      await interrupted.getByRole('button', { name: 'Retry' }).click()
      await expect
        .poll(() => page.locator('[data-retry-confirm]').textContent())
        .toMatch(/may already have been charged/)
      await page.clock.runFor(700)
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
      // Search, in the chat picker (once the Create picker has finished closing).
      await expect.poll(() => page.getByPlaceholder('Search video models').count()).toBe(0)
      await page.locator('[data-composer] [data-model-picker="chat"]').click()
      await page.getByRole('textbox', { name: 'Search models' }).fill('fakeco')
      await expect.poll(() => page.locator('[data-model-option]').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('branch from any message: your own one goes back in the box; an interrupted reply can be branched too (Phase 8, A4/A5)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      const reply = page.locator('[data-message-id="m-a1"]')
      const user = page.locator('[data-message-id="m-u1"]')
      // The footer's icons are always shown (1.7.1), with no hover or focus.
      const footer = user.getByRole('button', { name: 'Copy' }).locator('..')
      await expect
        .poll(() =>
          footer.evaluate(
            (e) =>
              (
                globalThis as unknown as { getComputedStyle(x: unknown): { opacity: string } }
              ).getComputedStyle(e).opacity
          )
        )
        .toBe('1')
      // The interrupted reply has Branch (it didn't before).
      expect(await reply.getByRole('button', { name: 'Branch' }).count()).toBe(1)
      // Your message's Branch is "Edit & resend" (the same action).
      await user.getByRole('button', { name: 'Edit & resend' }).click()
      await expect.poll(() => page.locator('main h1').textContent()).toMatch(/\(branch\)/)
      const calls = await page.evaluate(
        () =>
          (globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } }).stub
            .calls
      )
      expect(calls.filter((c) => c.name === 'branchSession').at(-1)?.args).toEqual([
        's-3',
        'm-u1',
        true
      ])
      await expect
        .poll(() => page.getByRole('textbox', { name: 'Message' }).inputValue())
        .toBe('A cozy reading nook by a rainy window')
      expect(await page.locator('[data-message]').count()).toBe(0)
      // It was an "Animate SVG" message: the new draft is one too.
      await expect.poll(() => page.locator('[data-animate-chip]').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  })
})
