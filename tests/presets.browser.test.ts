// Browser test: style presets (Phase 5). The composer's Style button lists
// the chat's project's presets and everyone's; picking one shows a chip, sets
// its options and adds its text when you send (recorded with the message);
// Save current as preset… opens the editor; Settings lists the global ones.
// The stub API only.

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
  h = await startApp('presets-browser')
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

describe('style presets', () => {
  it('in a project chat: the project’s and everyone’s; picking one adds its text on Send', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Expand Brand kit' }).click()
      await side(page).locator('[data-sidebar-row="in-p-brand:s-1"] [data-row-main]').click()
      await page.locator('[data-style-picker]').click()
      const menu = page.locator('[data-style-menu]')
      expect(
        await menu
          .locator('[data-style-group]')
          .evaluateAll((els) => els.map((e) => e.getAttribute('data-style-group')))
      ).toEqual(['project', 'global'])
      await menu.locator('[data-style-option="pr-brand"]').click()
      expect(await page.locator('[data-style-chip]').textContent()).toContain('Brand style')
      await page.getByRole('textbox', { name: 'Message' }).fill('The mascot waving')
      await page.keyboard.press('Control+Enter')
      await expect
        .poll(async () => (await calls(page, 'send')).at(-1)?.slice(1))
        .toEqual([
          'The mascot waving\n\nflat illustration, deep green and cream',
          expect.objectContaining({ preset: { id: 'pr-brand', name: 'Brand style' } })
        ])
      // Cleared after Send.
      await expect.poll(() => page.locator('[data-style-chip]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('search, and Save current as preset… opens the editor and saves', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-style-picker]').click()
      const menu = page.locator('[data-style-menu]')
      await menu.getByRole('textbox', { name: 'Search presets' }).fill('photo')
      await expect.poll(() => menu.locator('[data-style-option]').count()).toBe(1)
      // One click closes the menu and opens the editor (a busy CI runner took
      // over 5 s to finish it once: run 45091016459). The editor must open.
      await menu.getByRole('button', { name: /Save current as preset/ }).click({ timeout: 15_000 })
      const editor = page.locator('[data-preset-editor]')
      await editor.waitFor({ state: 'visible', timeout: 15_000 })
      await editor.getByLabel('Preset name').fill('Pixel art')
      await editor.getByLabel('Preset text').fill('16-bit pixel art')
      await editor.getByRole('button', { name: 'Make preset' }).click()
      await expect
        .poll(async () => (await calls(page, 'savePreset')).at(-1)?.[0])
        .toMatchObject({
          name: 'Pixel art',
          text: '16-bit pixel art',
          position: 'after',
          projectId: null
        })
      const saved = (await calls(page, 'savePreset')).at(-1)?.[0] as { options?: unknown }
      expect(saved.options).toBeTruthy() // "Also set the current options" starts on
    } finally {
      await closePage(page)
    }
  })

  it('Settings → Style presets lists the presets for every chat', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      const list = page.locator('[data-preset-list="global"]')
      await list.waitFor()
      expect(await list.locator('[data-preset]').count()).toBe(1)
      expect(await list.textContent()).toContain('Product photo')
      await list.getByRole('button', { name: 'Move Product photo to Trash' }).click()
      await expect.poll(() => calls(page, 'trashPreset')).toEqual([['pr-photo']])
    } finally {
      await closePage(page)
    }
  })

  it('a preset’s options are for that message only: never saved as the chat’s choices', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByText('Cozy reading nook').click()
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-option="pr-photo"]').click()
      // Its chip, and its options shown (High), but nothing saved for the chat.
      expect(await page.locator('[data-style-chip]').textContent()).toContain('Product photo')
      await page.locator('[data-style-chip]').getByRole('button').click()
      await page.getByRole('textbox', { name: 'Message' }).fill('A reading lamp')
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-option="pr-photo"]').click()
      await page.getByRole('textbox', { name: 'Message' }).press('Control+Enter')
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      expect(await calls(page, 'setSessionOptions')).toEqual([])
    } finally {
      await closePage(page)
    }
  })

  it('moving the open chat to a project loads its options again (the project’s defaults apply)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByText('Cozy reading nook').click()
      const reads = async (): Promise<number> =>
        (await calls(page, 'sendDefaults')).filter((c) => c[0] === 's-3').length
      // Once in the app; StrictMode (as in npm run dev) runs the effect twice.
      await expect.poll(reads).toBeGreaterThan(0)
      await page.waitForTimeout(200)
      const before = await reads()
      await page.locator('[data-project-chip]').click()
      await page
        .locator('[data-project-chooser]')
        .getByRole('button', { name: /Brand kit/ })
        .click()
      await expect.poll(reads).toBeGreaterThan(before)
    } finally {
      await closePage(page)
    }
  })

  it('changing one image option while a preset is on saves only that option', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByText('Cozy reading nook').click()
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-option="pr-photo"]').click() // quality: high
      await page.locator('[data-composer]').getByRole('button', { name: 'Options' }).click()
      await page.getByRole('button', { name: 'More' }).click()
      await expect.poll(async () => (await calls(page, 'setSessionOptions')).length).toBe(1)
      const [, saved] = (await calls(page, 'setSessionOptions'))[0] as [string, { image?: object }]
      expect(saved).toEqual({ image: { count: 2 } })
    } finally {
      await closePage(page)
    }
  })
})

// CI run 46972223765: Ctrl+Enter right after picking a preset sent nothing.
// Picking one left focus on the Style button (its menu gives focus back to it
// a moment after closing), where Ctrl+Enter did nothing. And a Send while the
// preset's images were still on their way sent the message without them.
describe('Send right after picking a preset', () => {
  /** The aria-label of what has focus now (null: nothing, or no label). */
  const focused = (page: Page): Promise<string | null> =>
    page.evaluate(
      () =>
        (
          globalThis as unknown as {
            document: { activeElement: { getAttribute: (n: string) => string | null } | null }
          }
        ).document.activeElement?.getAttribute('aria-label') ?? null
    )
  const hold = (page: Page): Promise<void> =>
    page.evaluate(() => {
      ;(globalThis as unknown as { stub: { assetHold: (() => void)[] | null } }).stub.assetHold = []
    })
  /** Let every held getAsset go, and hold nothing more. */
  const release = (page: Page): Promise<number> =>
    page.evaluate(() => {
      const s = (globalThis as unknown as { stub: { assetHold: (() => void)[] | null } }).stub
      const held = s.assetHold ?? []
      s.assetHold = null
      for (const r of held) r()
      return held.length
    })

  it('focus goes to the message box and Ctrl+Enter sends; from the Style button it sends too', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByText('Cozy reading nook').click()
      await page.getByRole('textbox', { name: 'Message' }).fill('A reading lamp')
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-option="pr-photo"]').click()
      await expect.poll(() => focused(page)).toBe('Message')
      // Wherever focus is now: it's the message box, so this sends.
      await page.keyboard.press('Control+Enter')
      await expect
        .poll(async () => (await calls(page, 'send')).map((c) => c.slice(1)))
        .toEqual([
          [
            'A reading lamp\n\nstudio lighting, white background, sharp focus',
            expect.objectContaining({ preset: { id: 'pr-photo', name: 'Product photo' } })
          ]
        ])
      // Escape gives focus back to the Style button: Ctrl+Enter there sends
      // too (it doesn't open the menu instead).
      await page.getByRole('textbox', { name: 'Message' }).fill('A desk lamp')
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-menu]').waitFor()
      await page.keyboard.press('Escape')
      await expect.poll(() => focused(page)).toBe('Style preset')
      await page.keyboard.press('Control+Enter')
      await expect
        .poll(async () => (await calls(page, 'send')).map((c) => c[1]))
        .toEqual([
          'A reading lamp\n\nstudio lighting, white background, sharp focus',
          'A desk lamp'
        ])
      expect(await page.locator('[data-style-menu]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('its images still on their way: Send waits for them, then sends them', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { presetKit: true })
    try {
      await side(page).getByText('Cozy reading nook').click()
      await page.getByRole('textbox', { name: 'Message' }).fill('A poster')
      await hold(page)
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-menu]').getByText('Kit', { exact: true }).click()
      await expect.poll(() => focused(page)).toBe('Message')
      await page.keyboard.press('Control+Enter')
      // Sending has started (Send waits), and nothing has gone without Kit's image.
      const sendButton = page
        .locator('[data-composer]')
        .getByRole('button', { name: 'Send', exact: true })
      await expect.poll(() => sendButton.isDisabled()).toBe(true)
      expect(await calls(page, 'send')).toEqual([])
      expect(await release(page)).toBeGreaterThan(0)
      await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
      const [, text, draft] = (await calls(page, 'send'))[0] as [
        string,
        string,
        { attachments?: { assetId: string }[]; preset?: unknown }
      ]
      expect(text).toBe('A poster')
      expect(draft.preset).toEqual({ id: 'pr-kit', name: 'Kit' })
      expect(draft.attachments?.map((a) => a.assetId)).toEqual(['img-3'])
    } finally {
      await closePage(page)
    }
  })
})

// 1.6.1: remove a preset and quickly pick another. The chat's options, read
// again for the one removed, could arrive late and replace the new preset's
// options while its chip still showed; and the new one was built on the
// removed one's options meanwhile. The stub holds sendDefaults until the
// test lets it through.
describe('removing a preset and quickly picking another', () => {
  const holdDefaults = (page: Page): Promise<unknown> =>
    page.evaluate(() => {
      ;(
        globalThis as unknown as { stub: { defaultsHold: (() => void)[] | null } }
      ).stub.defaultsHold = []
    })
  /** How many sendDefaults are held now. */
  const heldDefaults = (page: Page): Promise<number> =>
    page.evaluate(
      () =>
        (globalThis as unknown as { stub: { defaultsHold: (() => void)[] | null } }).stub
          .defaultsHold?.length ?? 0
    )
  /** Let every held sendDefaults go, and hold nothing more. */
  const releaseDefaults = (page: Page): Promise<number> =>
    page.evaluate(() => {
      const s = (globalThis as unknown as { stub: { defaultsHold: (() => void)[] | null } }).stub
      const held = s.defaultsHold ?? []
      s.defaultsHold = null
      for (const r of held) r()
      return held.length
    })
  /** Product photo (quality High) on, then removed while the chat's options are held, then Kit picked. */
  const switchPresets = async (page: Page): Promise<void> => {
    await side(page).getByText('Cozy reading nook').click()
    await page.locator('[data-style-picker]').click()
    await page.locator('[data-style-option="pr-photo"]').click()
    expect(await page.locator('[data-style-chip]').textContent()).toContain('Product photo')
    await holdDefaults(page)
    await page.locator('[data-style-chip]').getByRole('button').click()
    await expect.poll(() => heldDefaults(page)).toBe(1)
    await page.locator('[data-style-picker]').click()
    await page.locator('[data-style-menu]').getByText('Kit', { exact: true }).click()
    expect(await page.locator('[data-style-chip]').textContent()).toContain('Kit')
  }
  /** Type, wait until the window has drawn it (after anything already queued), and send. */
  const sendNow = async (
    page: Page
  ): Promise<{
    image: { quality?: string; count?: number }
    skills?: string[]
    preset?: unknown
  }> => {
    await page.getByRole('textbox', { name: 'Message' }).fill('A poster')
    const sendButton = page
      .locator('[data-composer]')
      .getByRole('button', { name: 'Send', exact: true })
    await expect.poll(() => sendButton.isEnabled()).toBe(true)
    await page.getByRole('textbox', { name: 'Message' }).press('Control+Enter')
    await expect.poll(async () => (await calls(page, 'send')).length).toBe(1)
    return (await calls(page, 'send'))[0][2] as {
      image: { quality?: string; count?: number }
      skills?: string[]
      preset?: unknown
    }
  }

  it('the chat’s options arriving late don’t replace the new preset’s', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { presetKit: true })
    try {
      await switchPresets(page)
      expect(await releaseDefaults(page)).toBe(1)
      const draft = await sendNow(page)
      expect(await page.locator('[data-style-chip]').count()).toBe(0) // sent: let go
      expect(draft.preset).toEqual({ id: 'pr-kit', name: 'Kit' })
      expect(draft.skills ?? []).toContain('exact-text')
    } finally {
      await releaseDefaults(page).catch(() => 0)
      await closePage(page)
    }
  })

  it('an option changed by hand while they load isn’t replaced by them', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByText('Cozy reading nook').click()
      await page.locator('[data-style-picker]').click()
      await page.locator('[data-style-option="pr-photo"]').click()
      await holdDefaults(page)
      await page.locator('[data-style-chip]').getByRole('button').click()
      await expect.poll(() => heldDefaults(page)).toBe(1)
      // No preset now: Count +1 by hand (saved for the chat).
      await page.locator('[data-composer]').getByRole('button', { name: 'Options' }).click()
      await page.getByRole('button', { name: 'More' }).click()
      await expect.poll(async () => (await calls(page, 'setSessionOptions')).length).toBe(1)
      await page.keyboard.press('Escape')
      expect(await releaseDefaults(page)).toBe(1)
      const draft = await sendNow(page)
      expect(draft.preset).toBeUndefined()
      expect(draft.image.count).toBe(2)
    } finally {
      await releaseDefaults(page).catch(() => 0)
      await closePage(page)
    }
  })

  it('the new preset is built on the chat’s options, not the removed one’s', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { presetKit: true })
    try {
      // The chat's options stay held: what's sent is what Kit was put over.
      await switchPresets(page)
      const draft = await sendNow(page)
      expect(draft.preset).toEqual({ id: 'pr-kit', name: 'Kit' })
      expect(draft.image.quality).toBe('auto')
    } finally {
      await releaseDefaults(page).catch(() => 0)
      await closePage(page)
    }
  })
})
