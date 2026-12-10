// Browser test (Phase 14a): Settings → Skills (list, turn off, view, new with
// its checks, duplicate, Move to Trash), the composer's Skills chip (auto-
// included from Background, pinning, off in Direct mode), and "What was sent"
// with Reuse in Direct (fills the composer, sends nothing). The stub API only.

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
  h = await startApp('skills-browser')
})
afterAll(async () => {
  await stopApp(h)
})

const calls = async (page: Page, name: string): Promise<unknown[][]> =>
  (
    await page.evaluate(
      () =>
        (globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } }).stub
          .calls
    )
  )
    .filter((c) => c.name === name)
    .map((c) => c.args)

const side = (page: Page) => page.locator('[data-main-sidebar]')

describe('Settings → Skills', () => {
  it('lists the 12 built-in skills; turn off, view, new (checked), duplicate, Trash', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      const list = page.locator('[data-skills-settings]')
      await list.waitFor()
      await expect.poll(() => list.locator('[data-skill]').count()).toBe(12)
      // Turn one off.
      await list.getByRole('checkbox', { name: 'Use exact-text' }).click()
      await expect.poll(() => calls(page, 'setSkillEnabled')).toEqual([['exact-text', false]])
      // View.
      await list.getByRole('button', { name: 'View print-and-merch' }).click()
      await expect.poll(() => page.locator('[data-skill-body]').textContent()).toMatch(/^# Print/)
      await page.keyboard.press('Escape')
      // New: a bad name is refused in words, then it saves.
      await list.getByRole('button', { name: 'New skill' }).click()
      const editor = page.getByRole('dialog', { name: 'New skill' })
      await editor.getByLabel('Skill name').fill('my--cards')
      await editor.getByLabel('Skill description').fill('Card art for my set.')
      await editor.getByLabel('Skill instructions').fill('# My cards\n\nFull bleed.')
      await editor.getByRole('button', { name: 'Save' }).click()
      await expect
        .poll(() => editor.locator('[data-skill-error]').textContent())
        .toMatch(/single hyphens/)
      await editor.getByLabel('Skill name').fill('my-cards')
      await editor.getByRole('button', { name: 'Save' }).click()
      await expect.poll(() => list.locator('[data-skill="my-cards"]').count()).toBe(1)
      // Duplicate a built-in: yours, and the built-in turned off.
      await list.getByRole('button', { name: 'Duplicate precise-edits' }).click()
      await expect.poll(() => list.locator('[data-skill="precise-edits-mine"]').count()).toBe(1)
      expect(
        await list
          .getByRole('checkbox', { name: 'Use precise-edits', exact: true })
          .getAttribute('data-state')
      ).toBe('unchecked')
      // Built-ins can't be deleted; yours go to the Trash.
      expect(
        await list.getByRole('button', { name: 'Move precise-edits to Trash', exact: true }).count()
      ).toBe(0)
      await list.getByRole('button', { name: 'Move my-cards to Trash' }).click()
      await expect.poll(() => calls(page, 'trashSkill')).toEqual([['my-cards']])
      await expect.poll(() => list.locator('[data-skill="my-cards"]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('Preview instructions shows the text (free: nothing is sent)', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      const box = page.locator('[data-preview-instructions]')
      await box.getByRole('button', { name: 'Preview instructions' }).click()
      await expect
        .poll(() => box.locator('[data-preview-text]').textContent())
        .toContain('Other image skills you can read with the load_skill tool:')
      expect(await calls(page, 'send')).toEqual([])
    } finally {
      await closePage(page)
    }
  })
})

describe('the composer’s Skills chip', () => {
  it('auto-includes from Background, pins for the chat, and is off in Direct mode', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).locator('[data-sidebar-row="pinned:s-4"] [data-row-main]').click()
      const chip = page.locator('[data-skills-chip]')
      await expect.poll(() => chip.textContent()).toBe('Skills')
      // Pin one: saved as the chat's own choice.
      await chip.click()
      await page.getByRole('checkbox', { name: 'Pin exact-text' }).click()
      await expect
        .poll(async () => (await calls(page, 'setSessionOptions')).at(-1))
        .toEqual(['s-4', { skills: ['exact-text'] }])
      await expect.poll(() => chip.textContent()).toContain('Exact text in images')
      await page.keyboard.press('Escape')
      // Direct mode: skills only for Write the prompt (Direct adds none).
      await page.getByRole('radio', { name: 'Direct' }).click()
      await expect
        .poll(() => page.locator('[data-skills-chip="direct"]').textContent())
        .toContain('Skills for Write the prompt')
    } finally {
      await closePage(page)
    }
  })
})

describe('What was sent', () => {
  it('shows the prompt, skills and steps; Reuse in Direct fills the composer and sends nothing', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const now = Date.now()
        const stub = (
          globalThis as unknown as {
            stub: {
              chats: Record<string, unknown[]>
              gallery: { images: unknown[] }
              texts: Record<string, string>
            }
          }
        ).stub
        stub.texts['sha-ins'] = 'SYSTEM\n\nSkills in use for this request.'
        stub.texts['sha-tc'] = '# Transparent cutouts\n\nUse PNG.'
        stub.gallery.images.push({
          id: 'img-sent',
          path: 'C:\\Users\\alex\\Pictures\\Image Studio\\frog.png',
          name: 'frog sticker',
          format: 'png',
          mime: 'image/png',
          width: 1024,
          height: 1024,
          prompt: 'A cartoon frog sticker, no background',
          imageRef: { provider: 'openai', model: 'gpt-image-2.6-flare' },
          chatRef: { provider: 'openai', model: 'gpt-6-luna' },
          options: { size: '1024x1024', quality: 'low', background: 'transparent', format: 'png' },
          sessionId: 's-4',
          messageId: 'a-sent',
          createdAt: now,
          sent: {
            mode: 'chat',
            promptFrom: 'tool',
            step: 1,
            reply: {
              instructions: 'sha-ins',
              skills: [{ name: 'exact-text', sha256: 'x', how: 'listed' }],
              loaded: [{ name: 'transparent-cutouts', sha256: 'sha-tc', how: 'loaded', step: 0 }]
            },
            estimate: { lines: [], usd: 0.01, unknown: false },
            name: { value: 'frog sticker', from: 'model' }
          }
        })
        stub.chats['s-4'] = [
          {
            id: 'u-sent',
            sessionId: 's-4',
            role: 'user',
            createdAt: now - 2,
            updatedAt: now - 2,
            status: 'done',
            text: 'Make a sticker of a frog'
          },
          {
            id: 'a-sent',
            sessionId: 's-4',
            role: 'assistant',
            createdAt: now - 1,
            updatedAt: now - 1,
            status: 'done',
            text: 'Here it is.',
            replyTo: 'u-sent',
            items: [{ type: 'image', key: 'k-sent', at: 0, status: 'done', assetId: 'img-sent' }]
          }
        ]
      })
      await side(page).locator('[data-sidebar-row="pinned:s-4"] [data-row-main]').click()
      // A preset picked in the draft goes when Reuse replaces it.
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-menu] [data-style-option="pr-photo"]').click()
      await expect.poll(() => page.locator('[data-style-chip]').count()).toBe(1)
      const card = page
        .locator('[data-image-card]')
        .filter({ has: page.locator('img') })
        .first()
      await card.getByRole('button', { name: 'More actions' }).click()
      await page.locator('[data-card-sent]').click()
      const panel = page.getByRole('dialog', { name: 'What was sent' })
      await panel.locator('[data-what-was-sent]').waitFor()
      expect(await panel.locator('[data-sent-prompt]').textContent()).toBe(
        'A cartoon frog sticker, no background'
      )
      await panel.locator('[data-sent-section="Skills"] > summary').click()
      await expect
        .poll(() => panel.locator('[data-sent-skill="loaded:transparent-cutouts"]').textContent())
        .toContain('Read in step 1; image in step 2')
      await panel.locator('[data-sent-section="Instructions"] > summary').click()
      await expect
        .poll(() => panel.locator('[data-sent-section="Instructions"]').textContent())
        .toContain('Skills in use for this request.')
      await panel.locator('[data-reuse-direct]').click()
      await expect
        .poll(() => page.getByRole('textbox', { name: 'Message' }).inputValue())
        .toBe('A cartoon frog sticker, no background')
      expect(await page.getByRole('radio', { name: 'Direct' }).getAttribute('data-state')).toBe(
        'on'
      )
      await expect.poll(() => page.locator('[data-style-chip]').count()).toBe(0)
      expect(await calls(page, 'send')).toEqual([])
    } finally {
      await closePage(page)
    }
  })
})

describe('Reuse in Direct from the gallery', () => {
  it('fills a composer that is still loading its defaults, with the copy that went', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.evaluate(() => {
        const stub = (
          globalThis as unknown as { stub: { gallery: { images: Record<string, unknown>[] } } }
        ).stub
        stub.gallery.images.unshift({
          id: 'img-reuse',
          path: 'C:\\Users\\alex\\Pictures\\Image Studio\\fox edit.png',
          name: 'fox edit',
          format: 'png',
          mime: 'image/png',
          width: 1024,
          height: 1024,
          prompt: 'Make the apron green',
          imageRef: { provider: 'openai', model: 'gpt-image-2.6-flare' },
          options: { size: '1024x1024', quality: 'low', format: 'png' },
          sessionId: 's-4',
          createdAt: Date.now() + 1000,
          lineage: { kind: 'edit', parentId: 'img-1', inputIds: ['img-1'], sentIds: ['img-2'] },
          sent: { mode: 'direct', promptFrom: 'direct' }
        })
      })
      await side(page).getByRole('button', { name: 'Gallery' }).click()
      await page.locator('#gallery-cell-img-reuse').click()
      await page.keyboard.press('Enter')
      const panel = page.locator('[data-detail-panel="img-reuse"]')
      await panel.locator('[data-detail-sent] > summary').click()
      await panel.locator('[data-reuse-direct]').click()
      // The chat opens; its composer loads its defaults after the reuse came.
      await expect
        .poll(() => page.getByRole('textbox', { name: 'Message' }).inputValue())
        .toBe('Make the apron green')
      await expect
        .poll(() => page.getByRole('radio', { name: 'Direct' }).getAttribute('data-state'))
        .toBe('on')
      // The image that went was a copy (img-2): that copy goes again.
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (
                globalThis as unknown as {
                  stub: { lastEstimate?: { mode: string; attachments?: unknown[] } }
                }
              ).stub.lastEstimate
          )
        )
        .toMatchObject({
          mode: 'direct',
          attachments: [{ assetId: 'img-1', role: 'edit', sendAssetId: 'img-2' }]
        })
      expect(await calls(page, 'send')).toEqual([])
    } finally {
      await closePage(page)
    }
  })
})
