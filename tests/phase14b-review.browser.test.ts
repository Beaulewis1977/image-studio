// PR #34 review (Phase 14b), in the browser over the in-memory stub:
//  - Try again waits for its send (one at a time); Copy copies the prompt
//    without its "Settings:" note; "What was sent" shows the helper's
//    instructions and skills;
//  - Write the prompt with an image that needs a copy asks for the copy;
//  - a preset's skill is for its message only (pinning another saves yours);
//  - a preset let go while its images load brings none.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('phase14b-review-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Call = { name: string; args: unknown[] }
type Stub = {
  calls: Call[]
  nextAttach: string[]
  sendHold: (() => void)[] | null
  assetHold: (() => void)[] | null
}
const calls = (page: Page, name: string): Promise<Call[]> =>
  page.evaluate(
    (n) => (globalThis as unknown as { stub: Stub }).stub.calls.filter((c) => c.name === n),
    name
  )
const hold = (page: Page, what: 'sendHold' | 'assetHold'): Promise<void> =>
  page.evaluate((w) => {
    ;(globalThis as unknown as { stub: Stub }).stub[w] = []
  }, what)
/** Let everything held go, and hold nothing more. */
const release = (page: Page, what: 'sendHold' | 'assetHold'): Promise<number> =>
  page.evaluate((w) => {
    const s = (globalThis as unknown as { stub: Stub }).stub
    const held = s[w] ?? []
    s[w] = null
    for (const r of held) r()
    return held.length
  }, what)
const PROMPT = 'A small green frog sticker, flat colours, thick outline.'

async function writePrompt(page: Page): Promise<void> {
  await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
  await page.getByRole('radio', { name: 'Direct' }).click()
  await page.getByRole('textbox', { name: 'Message' }).fill('frog sticker')
  await page.locator('[data-helper-estimate]').waitFor()
  await page.locator('[data-write-prompt]').click()
  await expect
    .poll(() => page.locator('[data-prompt-card] [data-helper-prompt]').last().textContent())
    .toBe(PROMPT)
}

describe('the Prompt card', () => {
  it('Try again waits for its send; Copy leaves out the Settings line; What was sent shows the helper’s request', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await writePrompt(page)
      const card = page.locator('[data-prompt-card]').last()
      // What was sent: the helper's instructions and skills.
      await card.locator('[data-helper-sent] > summary').click()
      await card.locator('[data-sent-section="Instructions"] > summary').click()
      await expect
        .poll(() => card.locator('[data-sent-section="Instructions"]').textContent())
        .toContain('You write one image prompt for the user.')
      await card.locator('[data-sent-section="Skills"] > summary').click()
      await card.locator('[data-sent-skill="auto:transparent-cutouts"]').waitFor()
      // Copy: the prompt only, never the Settings line.
      const reply = page.locator('[data-message="assistant"]').last()
      await reply.hover()
      await reply.getByRole('button', { name: 'Copy', exact: true }).click()
      await expect.poll(async () => (await calls(page, 'copyText')).at(-1)?.args[0]).toBe(PROMPT)
      // Try again: one send until it comes back.
      const sends = (await calls(page, 'send')).length
      await hold(page, 'sendHold')
      const again = card.locator('[data-helper-again]')
      await again.click()
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(sends + 1)
      expect(await again.isDisabled()).toBe(true)
      await again.click({ force: true })
      expect((await calls(page, 'send')).at(-1)!.args[2]).toMatchObject({
        helper: true,
        again: await reply.getAttribute('data-message-id')
      })
      expect(await release(page, 'sendHold')).toBe(1)
      await expect.poll(() => again.isDisabled()).toBe(false)
      expect((await calls(page, 'send')).length).toBe(sends + 1)
    } finally {
      await closePage(page)
    }
  })
})

describe('Write the prompt with an image that needs a copy', () => {
  it('stays on, and asks for the copy as Send does', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.getByRole('radio', { name: 'Direct' }).click()
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: Stub }).stub.nextAttach = ['anim.gif']
      })
      await page.getByRole('button', { name: 'Attach images' }).click()
      await expect.poll(() => page.locator('[data-tray-item]').count()).toBe(1)
      await page.getByRole('textbox', { name: 'Message' }).fill('frog sticker')
      await page.locator('[data-helper-estimate]').waitFor()
      const write = page.locator('[data-write-prompt]')
      await expect.poll(() => write.isDisabled()).toBe(false)
      await write.click()
      await page.locator('[data-copies-list]').waitFor()
      expect(await page.locator('[data-copies-list]').textContent()).toContain('PNG')
      expect(await calls(page, 'send')).toEqual([])
    } finally {
      await closePage(page)
    }
  })
})

describe('a preset’s skills and images', () => {
  it('its skill is for its message only: pinning another saves only yours', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { presetKit: true })
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.getByRole('radio', { name: 'Chat', exact: true }).click()
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-menu]').getByText('Kit', { exact: true }).click()
      await expect
        .poll(() => page.locator('[data-skills-chip]').textContent())
        .toContain('Exact text in images')
      await page.locator('[data-skills-chip]').click()
      await page.getByRole('checkbox', { name: 'Pin logos-and-icons' }).click()
      await expect
        .poll(async () => (await calls(page, 'setSessionOptions')).at(-1)?.args[1])
        .toEqual({ skills: ['logos-and-icons'] })
    } finally {
      await closePage(page)
    }
  })

  it('let go while its images load, it brings none', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { presetKit: true })
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.getByRole('radio', { name: 'Chat', exact: true }).click()
      await hold(page, 'assetHold')
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-menu]').getByText('Kit', { exact: true }).click()
      await page.getByRole('button', { name: 'Remove the Kit style' }).click()
      expect(await release(page, 'assetHold')).toBeGreaterThan(0)
      // Its image would be in the tray within a moment if it were still let in.
      await page.waitForTimeout(400)
      expect(await page.locator('[data-tray-item]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })
})
