// Browser test: the Settings page — every setting on the page once, search,
// folding, the menu, "Changed" with reset and Undo, and options that follow
// the chosen model (unsupported ones disabled, values adjusted).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { SETTINGS } from '../src/shared/settings-registry'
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
  h = await startApp('settings-browser')
})
afterAll(async () => {
  await stopApp(h)
})

async function openSettings(page: Page): Promise<void> {
  await page.keyboard.press('Control+,')
  await settingsArrived(page)
}

const saved = (page: Page) =>
  page.evaluate(
    () =>
      (globalThis as unknown as { stub: { settings: Record<string, Record<string, unknown>> } })
        .stub.settings
  )

describe('Settings page', () => {
  it("models list (1.9.0): a new chat model's prices; Hide moves a model to Hidden, Unhide brings it back", async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      const list = page.locator('[data-setting-id="account.models"] [data-models-list]')
      const nova = list.locator('[data-new-model="gpt-7-nova"]')
      await nova.waitFor()
      // No price yet: it asks before each request (the daily cap is off).
      expect(await nova.locator('[data-missing-prices]').textContent()).toMatch(
        /No input or output price entered: it asks before each request/
      )
      await nova.getByLabel('Input / 1M').fill('8')
      await nova.getByLabel('Input / 1M').blur()
      await expect
        .poll(async () => (await saved(page)).models?.added)
        .toMatchObject({ 'openai:gpt-7-nova': { inputUsd: 8, outputUsd: null } })
      // $0 isn't a price for an OpenAI or Google model.
      await nova.getByLabel('Output / 1M').fill('0')
      expect(await nova.getByLabel('Output / 1M').getAttribute('aria-invalid')).toBe('true')
      await list.getByRole('button', { name: 'Hide gpt-7-nova', exact: true }).click()
      const hidden = page.locator('[data-setting-id="account.models"] [data-hidden-models]')
      await hidden.waitFor()
      expect(await list.locator('[data-new-model="gpt-7-nova"]').count()).toBe(0)
      expect((await saved(page)).models?.hidden).toEqual(['openai:gpt-7-nova'])
      await hidden.locator('summary').click()
      await hidden.getByRole('button', { name: 'Unhide gpt-7-nova', exact: true }).click()
      await hidden.waitFor({ state: 'detached' })
      expect((await saved(page)).models?.hidden).toEqual([])
      await list.locator('[data-new-model="gpt-7-nova"]').waitFor()
    } finally {
      await closePage(page)
    }
  })

  it('a new chat model is labelled "New" in the Chat picker and in Settings (1.9.0)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await page.locator('[data-main-sidebar]').getByText('Isometric city block').click()
      await page.locator('[data-composer] [data-model-picker="chat"]').click()
      const option = page.locator('[data-model-option="openai:gpt-7-nova"]')
      await option.waitFor()
      expect((await option.locator('[data-new-badge]').textContent())?.trim()).toBe('New')
      await page.keyboard.press('Escape')
      await option.waitFor({ state: 'detached' })
      await openSettings(page)
      const row = page.locator(
        '[data-setting-id="account.models"] [data-models-list] li[title="gpt-7-nova"]'
      )
      await row.waitFor()
      expect((await row.locator('[data-new-badge]').textContent())?.trim()).toBe('New')
    } finally {
      await closePage(page)
    }
  })

  it('Longest reply never shows a number that wasn’t saved (1.9.0, round 2: P2 #7)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      const list = page.locator('[data-setting-id="account.models"] [data-models-list]')
      const nova = list.locator('[data-new-model="gpt-7-nova"]')
      await nova.waitFor()
      const field = nova.getByLabel('Longest reply (tokens)')
      const entry = async () =>
        ((await saved(page)).models?.added as Record<string, { maxOutput: number }> | undefined)?.[
          'openai:gpt-7-nova'
        ]
      expect(await field.inputValue()).toBe('4096')
      // Under the least it takes: an error, and back to what's saved (nothing saved).
      await field.fill('10')
      await field.blur()
      await expect.poll(() => field.inputValue()).toBe('4096')
      expect(await nova.locator('[data-longest-error]').textContent()).toBe(
        'Enter 16 to 1,000,000 tokens: it stays at 4,096.'
      )
      expect(await field.getAttribute('aria-invalid')).toBe('true')
      expect(await entry()).toBeUndefined()
      // A good one is saved and stays, and the error goes.
      await field.fill('2000')
      await field.blur()
      await expect.poll(async () => (await entry())?.maxOutput).toBe(2000)
      expect(await field.inputValue()).toBe('2000')
      expect(await nova.locator('[data-longest-error]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('Longest reply after a failed save shows what’s saved now, two overlapping saves too (1.9.0, round 3: P2 #3)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    type Holds = {
      stub: { failSettings: boolean; settingsHold: ((fail?: boolean) => void)[] | null }
    }
    try {
      await openSettings(page)
      const list = page.locator('[data-setting-id="account.models"] [data-models-list]')
      const nova = list.locator('[data-new-model="gpt-7-nova"]')
      await nova.waitFor()
      const field = nova.getByLabel('Longest reply (tokens)')
      const error = nova.locator('[data-longest-error]')
      const entry = async () =>
        ((await saved(page)).models?.added as Record<string, { maxOutput: number }> | undefined)?.[
          'openai:gpt-7-nova'
        ]
      // A save that fails: back to what's saved, and the error names it.
      await page.evaluate(() => {
        ;(globalThis as unknown as Holds).stub.failSettings = true
      })
      await field.fill('2000')
      await field.blur()
      await expect.poll(() => error.textContent()).toBe('That wasn’t saved: it stays at 4,096.')
      expect(await field.inputValue()).toBe('4096')
      // Two saves under way at once: the second is saved, then the first fails.
      await page.evaluate(() => {
        const stub = (globalThis as unknown as Holds).stub
        stub.failSettings = false
        stub.settingsHold = []
      })
      await field.fill('2000')
      await field.blur()
      await field.fill('3000')
      await field.blur()
      await expect
        .poll(() =>
          page.evaluate(() => (globalThis as unknown as Holds).stub.settingsHold?.length ?? 0)
        )
        .toBe(2)
      await page.evaluate(() => (globalThis as unknown as Holds).stub.settingsHold![1]())
      await expect.poll(async () => (await entry())?.maxOutput).toBe(3000)
      await page.evaluate(() => {
        const stub = (globalThis as unknown as Holds).stub
        const first = stub.settingsHold![0]
        stub.settingsHold = null
        first(true)
      })
      await expect.poll(() => error.textContent()).toBe('That wasn’t saved: it stays at 3,000.')
      expect(await field.inputValue()).toBe('3000')
      expect((await entry())?.maxOutput).toBe(3000)
    } finally {
      await closePage(page)
    }
  })

  it('every setting in the registry is on the page exactly once', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      for (const d of SETTINGS)
        expect(await page.locator(`[data-setting-id="${d.id}"]`).count(), d.id).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('the menu shows in place of the sidebar (and the sidebar comes back)', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const menu = page.locator('[data-settings-sidebar]')
      const main = page.locator('[data-main-sidebar]')
      // Hidden by visibility, not slid off to the side (Chromium once never drew it).
      expect(
        await menu.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).visibility)
      ).toBe('hidden')
      await openSettings(page)
      await expect
        .poll(() =>
          menu.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).visibility)
        )
        .toBe('visible')
      await expect
        .poll(() => page.getByRole('button', { name: 'Back to the app' }).isVisible())
        .toBe(true)
      expect(await menu.locator('[data-menu-item]').count()).toBeGreaterThan(10)
      const box = (await menu.boundingBox())!
      expect(box.x).toBe(0)
      await expect
        .poll(() =>
          main.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).visibility)
        )
        .toBe('hidden')
      expect(await main.getAttribute('inert')).not.toBeNull()
      await page.getByRole('button', { name: 'Back to the app' }).click()
      await expect
        .poll(() =>
          main.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).visibility)
        )
        .toBe('visible')
      await expect
        .poll(() =>
          menu.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).visibility)
        )
        .toBe('hidden')
    } finally {
      await closePage(page)
    }
  })

  it('search filters as you type, and clearing brings everything back', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      const search = page.locator('[data-settings-sidebar] [data-settings-search]')
      await search.fill('transparent')
      await expect
        .poll(() => page.locator('[data-settings-count]').first().textContent())
        .toBe('1 result')
      expect(await page.locator('[data-setting-id="generation.background"]').isVisible()).toBe(true)
      expect(await page.locator('[data-setting-id="general.theme"]').isVisible()).toBe(false)
      await search.press('Escape')
      await expect
        .poll(() => page.locator('[data-setting-id="general.theme"]').isVisible())
        .toBe(true)
    } finally {
      await closePage(page)
    }
  })

  it('sections fold, and the menu jumps to a section', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      await page.locator('[data-collapse="general"]').click()
      await expect
        .poll(() => page.locator('[data-setting-id="general.theme"]').isVisible())
        .toBe(false)
      await page.locator('[data-collapse="general"]').click()
      await page.locator('[data-menu-item="data"]').click()
      await expect
        .poll(() => page.locator('[data-menu-item="data"]').getAttribute('aria-current'))
        .toBe('location')
    } finally {
      await closePage(page)
    }
  })

  it('“Changed”, reset, and Undo', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      const item = page.locator('[data-setting-id="generation.quality"]')
      await item.getByRole('radio', { name: 'High', exact: true }).click()
      await expect.poll(async () => (await saved(page)).generation.quality).toBe('high')
      await expect.poll(() => item.locator('[data-changed-marker]').count()).toBe(1)
      await expect
        .poll(() => page.locator('[data-changed-count="generation"]').textContent())
        .toBe('1 changed')
      await page.locator('[data-reset-setting="generation.quality"]').click()
      await expect.poll(async () => (await saved(page)).generation.quality).toBe('auto')
      await page.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(async () => (await saved(page)).generation.quality).toBe('high')
    } finally {
      await closePage(page)
    }
  })

  it('options follow the image model: unsupported ones are disabled, values adjusted', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      const quality = page.locator('[data-setting-id="generation.quality"]')
      await quality.getByRole('radio', { name: 'Max', exact: true }).click()
      await expect.poll(async () => (await saved(page)).generation.quality).toBe('max')
      await page.locator('[data-model-picker="image+video"]').click()
      await page.locator('[data-model-option="openai:gpt-image-2"]').click()
      await expect
        .poll(async () => (await saved(page)).generation.imageModel)
        .toEqual({ provider: 'openai', model: 'gpt-image-2' })
      // Max isn't there on GPT-Image 2: moved to High, and Max/XHigh are disabled.
      await expect.poll(async () => (await saved(page)).generation.quality).toBe('high')
      expect(await quality.getByRole('radio', { name: 'Max', exact: true }).isDisabled()).toBe(true)
      // GPT-Image 2 has no complexity option: its own options don't show it.
      await expect
        .poll(() =>
          page.locator('[data-setting-id="generation.extras"] [data-extra="complexity"]').count()
        )
        .toBe(0)
      expect(
        await page
          .locator('[data-setting-id="generation.extras"] [data-extra="moderation"]')
          .count()
      ).toBe(1)
      // The retiring model shows its date.
      await expect
        .poll(() => page.locator('[data-setting-id="generation.image-model"]').textContent())
        .toMatch(/Retiring Feb 10, 2027/)
    } finally {
      await closePage(page)
    }
  })

  it('reasoning effort only offers what the chat model accepts', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      const effort = page.getByRole('combobox', { name: 'Reasoning effort' })
      await effort.click()
      const sol = await page.getByRole('option').allTextContents()
      // GPT-6.2 Sol: OpenAI rejects `none`.
      expect(sol).toContain('Max')
      expect(sol).toContain('Extra high')
      expect(sol).not.toContain('None (instant)')
      await page.keyboard.press('Escape')
      await page.locator('[data-model-picker="chat"]').click()
      await page.locator('[data-model-option="openai:gpt-6.1-terra"]').click()
      await expect
        .poll(async () => (await saved(page)).chat.model)
        .toEqual({ provider: 'openai', model: 'gpt-6.1-terra' })
      await effort.click()
      // GPT-6.1 Terra: none … max, medium by default (its model page).
      const terra = await page.getByRole('option').allTextContents()
      expect(terra).toContain('None (instant)')
      expect(terra).toContain('Max')
      expect(terra).toContain('Default (Medium)')
    } finally {
      await closePage(page)
    }
  })

  it('a failed save shows what the app has, and says so', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: { failSettings: boolean } }).stub.failSettings = true
      })
      const theme = page.locator('[data-setting-id="general.theme"]')
      await theme.getByRole('radio', { name: 'Light' }).click()
      await expect.poll(() => page.getByText('Couldn’t save the setting').count()).toBe(1)
      expect(await theme.getByRole('radio', { name: 'System' }).getAttribute('data-state')).toBe(
        'on'
      )
    } finally {
      await closePage(page)
    }
  })

  it('the price table: your own price is saved, used and taken back (Phase 8, A2)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      const table = page.locator('[data-price-table]')
      await table.getByRole('textbox', { name: 'Find a model in the price table' }).fill('sol')
      const input = table.getByRole('textbox', {
        name: 'Your price: Input per 1M tokens',
        exact: true
      })
      await input.fill('2.5')
      await input.press('Enter')
      const patches = async (): Promise<unknown[]> =>
        (
          await page.evaluate(
            () =>
              (globalThis as unknown as { stub: { calls: { name: string; args: unknown[] }[] } })
                .stub.calls
          )
        )
          .filter((c) => c.name === 'updateSettings')
          .map((c) => c.args[0])
      await expect
        .poll(async () => JSON.stringify((await patches()).at(-1)))
        .toContain('"priceOverrides":[{"model":"gpt-6.2-sol","unit":"input_token","usd":2.5}]')
      // The long-context price is its own row.
      expect(
        await table
          .getByRole('textbox', { name: /Your price: Input per 1M tokens, over 272K input/ })
          .count()
      ).toBe(1)
      // ↺ goes back to the bundled price.
      await table
        .getByRole('button', { name: 'Back to the bundled price: Input per 1M tokens' })
        .click()
      await expect
        .poll(async () => JSON.stringify((await patches()).at(-1)))
        .toContain('"priceOverrides":[]')
    } finally {
      await closePage(page)
    }
  })

  it('backup and import: what’s in it, the library only when ticked, and import says what it keeps (Phase 8, A1)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openSettings(page)
      const box = page.locator('[data-backup]')
      await box.scrollIntoViewIfNeeded()
      await expect.poll(() => box.textContent()).toMatch(/never in it/)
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
      await box.getByRole('checkbox', { name: 'Include the library’s images' }).click()
      await box.getByRole('button', { name: /Back up/ }).click()
      await expect.poll(async () => (await calls('createBackup')).at(-1)).toEqual([true])
      // Import: the confirmation lists what's kept, and nothing happens before OK.
      await box.getByRole('button', { name: /Import a backup/ }).click()
      const facts = page.locator('[data-import-facts]')
      await expect.poll(() => facts.textContent()).toMatch(/kept as a dated copy/)
      expect(await facts.textContent()).toMatch(/API key, phone pairings and ffmpeg stay/)
      expect(await calls('importBackup')).toEqual([])
      await page.getByRole('button', { name: 'Import and restart' }).click()
      await expect.poll(async () => (await calls('importBackup')).at(-1)).toEqual(['t-1'])
    } finally {
      await closePage(page)
    }
  })
})
