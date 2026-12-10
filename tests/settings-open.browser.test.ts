// Browser test: opening Settings in steps (1.8.2). The page goes up as an empty
// page first, then the first two sections, then one section per task, so
// opening it never blocks for long (on a slow runner the click once timed out).
// The browser's clock is held, so every step is one we let happen: nothing here
// depends on how fast the machine is. Stub API only.
//
// Checks: two sections at first; the menu, the amber dots, "N changed" and
// Reset section come from the settings (not from what's on the page yet); every
// link still lands on its setting, including the last sections; leaving
// Settings while sections are still arriving leaves nothing behind; saving is
// unchanged. Each section renders on its own (1.8.2): a change in one still
// shows in another that reads the same settings, and neither saves back the
// other's old values.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { SECTIONS } from '../src/shared/settings-registry'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('settings-open-browser')
})
afterAll(async () => {
  await stopApp(h)
})

/**
 * Settings still arriving (a slow or busy machine): wait for that event, with a
 * bound, instead of the 5 s every other action gets.
 */
const ARRIVES = { timeout: 30_000 }

/**
 * A page whose actions wait up to 30 s, not 5: these tests start while the page
 * is still being drawn (a slow or busy machine), and wait for it to arrive.
 */
async function patient(h: Harness): Promise<Page> {
  const page = await openApp(h)
  page.setDefaultTimeout(30_000)
  return page
}

const side = (page: Page) => page.locator('[data-main-sidebar]')
const sections = (page: Page) => page.locator('[data-settings-section]')
const saved = (page: Page) =>
  page.evaluate(
    () =>
      (globalThis as unknown as { stub: { settings: Record<string, Record<string, unknown>> } })
        .stub.settings
  )

/** Hold the page's clock: timers (and animation frames) fire only when we say. */
async function holdClock(page: Page): Promise<void> {
  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 1_000))
}

/** Click Settings with the clock held; the page goes up on the first step (the empty page's). */
async function openHeld(page: Page): Promise<void> {
  await side(page).getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('main', { name: 'Settings' }).waitFor()
  await page.clock.runFor(1)
  await page.locator('[data-settings-section="general"]').waitFor()
}

/**
 * One step of time (1 ms) at a time until `done`: a section arrives per step,
 * so this stops as soon as the thing we wait for is on the page.
 */
async function stepUntil(page: Page, done: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    await page.clock.runFor(1)
    if (await done()) return
    // Let the page draw what the step put on it (real time, not the held clock's).
    await page.waitForTimeout(15)
  }
  throw new Error('The page never got there')
}

/** Turn the daily cap on at $0.25: it's changed, and below the per-request limit (an amber dot). */
async function setDailyCap(page: Page): Promise<void> {
  const item = page.locator('[data-setting-id="billing.daily-cap"]')
  await item.getByRole('switch', { name: 'Daily spending cap' }).click()
  const amount = item.getByRole('textbox', { name: 'Daily cap amount' })
  await amount.fill('0.25')
  await amount.press('Enter')
  await expect
    .poll(async () => (await saved(page)).spending.dailyCap)
    .toEqual({
      enabled: true,
      usd: 0.25
    })
}

describe('opening Settings in steps', () => {
  it('two sections first, then one per step; the menu lists every section from the start', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await patient(h)
    try {
      await holdClock(page)
      await openHeld(page)
      expect(await sections(page).count()).toBe(2)
      // The menu is the registry's list, not what's on the page yet.
      for (const s of SECTIONS)
        expect(await page.locator(`[data-menu-item="${s.id}"]`).count(), s.id).toBe(1)
      // One step of time: one more section (not all of them).
      await stepUntil(page, async () => (await sections(page).count()) >= 3)
      expect(await sections(page).count()).toBe(3)
      // Time moves again: the rest arrive, the last one last.
      await page.clock.resume()
      await page
        .locator('[data-setting-id="advanced.about"]')
        .waitFor({ state: 'attached', ...ARRIVES })
      expect(await sections(page).count()).toBe(SECTIONS.length)
      // The menu's own scrolling (it keeps the section in view) never nudges the sidebar sideways.
      expect(
        await page.evaluate<number>("document.querySelector('[data-sidebar-slot]').scrollLeft")
      ).toBe(0)
    } finally {
      await closePage(page)
    }
  }, 90_000)

  it('a search puts every section on at once', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await patient(h)
    try {
      await holdClock(page)
      await openHeld(page)
      expect(await sections(page).count()).toBe(2)
      await page.getByRole('searchbox', { name: 'Search settings' }).fill('daily cap')
      await page.locator('[data-setting-id="billing.daily-cap"]').waitFor(ARRIVES)
      expect(await sections(page).count()).toBe(SECTIONS.length)
      expect(await page.locator('[data-setting-id="billing.daily-cap"]').isVisible()).toBe(true)
      // No "No settings match" for a real match; and a made-up word says so.
      expect(await page.getByText('No settings match').count()).toBe(0)
      await page.getByRole('searchbox', { name: 'Search settings' }).fill('zzzzqqq')
      await expect.poll(() => page.getByText('No settings match').count()).toBe(1)
    } finally {
      await closePage(page)
    }
  }, 90_000)
})

describe('what is shown comes from the settings, not from what is on the page', () => {
  it('a changed setting in a later section: its amber dot, “N changed” and Reset section', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await patient(h)
    try {
      // All sections arrive: change the daily cap (saved as always).
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await page
        .locator('[data-setting-id="advanced.about"]')
        .waitFor({ state: 'attached', ...ARRIVES })
      await setDailyCap(page)
      await expect
        .poll(() => page.locator('[data-changed-count="billing"]').textContent())
        .toBe('1 changed')
      await page.getByRole('button', { name: 'Back to the app' }).click()

      // Back in: only two sections on the page, the clock held.
      await holdClock(page)
      await openHeld(page)
      expect(await sections(page).count()).toBe(2)
      // The menu still has Billing, with its amber dot (the daily cap is below the per-request limit).
      expect(await page.locator('[data-menu-item="billing"]').count()).toBe(1)
      expect(await page.locator('[data-attention="billing"]').count()).toBe(1)
      // Its header isn't on the page, so nothing to Reset there yet (the section comes first).
      expect(await page.locator('[data-reset-section="billing"]').count()).toBe(0)

      // The menu's link goes to Billing: the jump waits for the section to arrive.
      await page.locator('[data-menu-item="billing"]').click()
      await stepUntil(
        page,
        async () => (await page.locator('[data-changed-count="billing"]').count()) === 1
      )
      await page.clock.resume()
      expect(await page.locator('[data-changed-count="billing"]').textContent()).toBe('1 changed')
      const item = page.locator('[data-setting-id="billing.daily-cap"]')
      await item.waitFor(ARRIVES)
      expect(await item.locator('[data-changed-marker]').count()).toBe(1)

      // Reset the section: the cap goes back to its default (and Undo puts it back).
      await page.locator('[data-reset-section="billing"]').click()
      await page.getByRole('button', { name: 'Reset 1 setting' }).click()
      await expect
        .poll(async () => (await saved(page)).spending.dailyCap)
        .toEqual({ enabled: false, usd: 5 })
      await page.getByRole('button', { name: 'Undo' }).click()
      await expect
        .poll(async () => (await saved(page)).spending.dailyCap)
        .toEqual({ enabled: true, usd: 0.25 })
    } finally {
      await closePage(page)
    }
  }, 90_000)

  it('late settings save as before: budget hard stop and the daily cap (what the stub saved)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await patient(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      // All of the page has arrived before we save.
      await page
        .locator('[data-setting-id="advanced.about"]')
        .waitFor({ state: 'attached', ...ARRIVES })
      const budgets = page.locator('[data-budget-settings]')
      await budgets.getByRole('switch', { name: 'OpenAI budget' }).click()
      await expect
        .poll(async () => {
          const s = (await saved(page)).spending as {
            providers?: { openai?: { budget?: { enabled?: boolean } } }
          }
          return s.providers?.openai?.budget?.enabled
        })
        .toBe(true)
      await setDailyCap(page)
    } finally {
      await closePage(page)
    }
  }, 90_000)
})

describe('each section renders on its own: one that reads the same settings still follows', () => {
  /** Settings open, every section on the page. */
  async function openAll(page: Page): Promise<void> {
    await side(page).getByRole('button', { name: 'Settings' }).click()
    await page
      .locator('[data-setting-id="advanced.about"]')
      .waitFor({ state: 'attached', ...ARRIVES })
  }

  it('Generation → Library (Remove location); Video → Generation (GIF); Account → the page (a key)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await patient(h)
    try {
      await openAll(page)
      // Generation → Edits & references → Remove location: Library's export defaults say so.
      const exportDefaults = page.locator('[data-setting-id="library.export"]')
      expect(await exportDefaults.textContent()).toContain('Location data is removed')
      await page
        .locator('[data-setting-id="edits.location"]')
        .getByRole('switch', { name: 'Remove location before sending' })
        .click()
      await expect.poll(() => exportDefaults.textContent()).toContain('Location data is kept')
      expect((await saved(page)).edits.removeLocation).toBe(false)

      // Video → Make GIF the default: Generation's File format and its hint follow.
      const gif = page
        .locator('[data-setting-id="generation.format"]')
        .getByRole('radiogroup', { name: 'File format' })
        .getByRole('radio', { name: 'GIF' })
      expect(await gif.getAttribute('aria-checked')).toBe('false')
      await page
        .locator('[data-gif-default-format]')
        .getByRole('button', { name: 'Make GIF the default' })
        .click()
      await expect.poll(() => gif.getAttribute('aria-checked')).toBe('true')
      expect(await page.locator('[data-setting-id="generation.format"]').textContent()).toContain(
        'Animated GIF (2–16 frames).'
      )
      expect(await page.locator('[data-gif-default-format]').textContent()).toContain(
        'New images are made as GIFs by default.'
      )
      expect((await saved(page)).generation.format).toBe('gif')

      // Account → a Google key: the page's own line lists Google's address.
      const intro = page.getByText('Everything stays on this PC.')
      expect(await intro.textContent()).not.toContain('generativelanguage.googleapis.com')
      const list = page.locator('[data-key-list="google"]')
      await list.getByLabel('Name for the new Google key').fill('Personal')
      await list
        .getByLabel('New Google key', { exact: true })
        .fill('AIzaSyFAKE-personal-0000000001')
      await list.getByRole('button', { name: /^(Save key|Add key)$/ }).click()
      await expect
        .poll(() => intro.textContent())
        .toContain('generativelanguage.googleapis.com/v1beta')
    } finally {
      await closePage(page)
    }
  }, 90_000)

  it('Billing and Batch both save spending: neither puts back what the other saved', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await patient(h)
    const spending = async (): Promise<{
      batch: { usd: number }
      warnAt: number[]
      dailyCap: { enabled: boolean; usd: number }
    }> => (await saved(page)).spending as never
    try {
      await openAll(page)
      // Batch → the batch budget.
      const batch = page.locator('[data-batch-budget]')
      const amount = batch.getByRole('textbox', { name: 'Batch budget amount' })
      await amount.fill('40')
      await amount.press('Enter')
      await expect.poll(async () => (await spending()).batch.usd).toBe(40)

      // Billing → Warn at: the Batch section's hint follows.
      const warn = page
        .locator('[data-setting-id="billing.warn-at"]')
        .getByRole('textbox', { name: 'Warn at' })
      await warn.fill('50, 90')
      await warn.press('Tab')
      await expect.poll(() => batch.textContent()).toContain('Warns at 50% and 90%.')
      // Billing → the daily cap: the batch budget stays $40 (saved and on the page).
      await setDailyCap(page)
      expect((await spending()).batch.usd).toBe(40)
      expect((await spending()).warnAt).toEqual([50, 90])
      expect(await amount.inputValue()).toBe('40')

      // Batch again: Billing's values stay.
      await amount.fill('45')
      await amount.press('Enter')
      await expect.poll(async () => (await spending()).batch.usd).toBe(45)
      expect((await spending()).dailyCap).toEqual({ enabled: true, usd: 0.25 })
      expect((await spending()).warnAt).toEqual([50, 90])
      expect(await warn.inputValue()).toBe('50, 90')
    } finally {
      await closePage(page)
    }
  }, 90_000)
})

describe('leaving Settings while sections are still arriving', () => {
  /** Count the page's short timers (the steps' own: 1 ms or less) still waiting to fire. */
  async function watchStepTimers(page: Page): Promise<() => Promise<number>> {
    // A string: this file is type-checked without the DOM library.
    await page.evaluate(`(() => {
      const w = window
      const pending = new Set()
      const set = w.setTimeout.bind(w)
      const clear = w.clearTimeout.bind(w)
      w.setTimeout = (fn, ms, ...args) => {
        if ((ms ?? 0) > 1) return set(fn, ms, ...args)
        const id = set((...a) => { pending.delete(id); fn(...a) }, ms, ...args)
        pending.add(id)
        return id
      }
      w.clearTimeout = (id) => { pending.delete(id); return clear(id) }
      w.__stepTimers = pending
    })()`)
    return () => page.evaluate<number>('window.__stepTimers.size')
  }

  it('no errors, no timer left running, and the next visit starts light again', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await patient(h)
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    try {
      await holdClock(page)
      const waiting = await watchStepTimers(page)
      await openHeld(page)
      await stepUntil(page, async () => (await sections(page).count()) >= 4)
      expect(await sections(page).count()).toBeLessThan(SECTIONS.length)
      // Away from Settings in the middle of it: the next step's timer goes with it.
      await page.getByRole('button', { name: 'Back to the app' }).click()
      await expect.poll(() => sections(page).count()).toBe(0)
      await expect.poll(waiting).toBe(0)
      // Time passes while away; coming back, it starts with two sections again.
      await page.clock.runFor(2_000)
      await openHeld(page)
      expect(await sections(page).count()).toBe(2)
      // And it still completes.
      await page.clock.resume()
      await page
        .locator('[data-setting-id="advanced.about"]')
        .waitFor({ state: 'attached', ...ARRIVES })
      expect(errors).toEqual([])
    } finally {
      await closePage(page)
    }
  }, 90_000)
})

describe('links into Settings still land on their setting', () => {
  // A string: this file is type-checked without the DOM library.
  const inView = (page: Page, id: string): Promise<boolean> =>
    page.evaluate<boolean>(
      `(() => {
        const r = document.querySelector('[data-setting-id="${id}"]').getBoundingClientRect()
        return r.top >= 0 && r.bottom <= window.innerHeight
      })()`
    )

  it('the palette → the last section; Ctrl+, ; the menu → the last section', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await patient(h)
    try {
      // The palette: a setting in the last section (About).
      await page.keyboard.press('Control+k')
      await page.getByRole('option', { name: /Open a setting/ }).click()
      await page.keyboard.type('About')
      await page.keyboard.press('Enter')
      await page.locator('[data-setting-id="advanced.about"][data-highlighted]').waitFor(ARRIVES)
      expect(await inView(page, 'advanced.about')).toBe(true)
      // Back out and in again with Ctrl+,: it opens, starting at the top or where it was.
      await page.getByRole('button', { name: 'Back to the app' }).click()
      await page.keyboard.press('Control+,')
      await page.getByRole('main', { name: 'Settings' }).waitFor()
      await page
        .locator('[data-setting-id="advanced.about"]')
        .waitFor({ state: 'attached', ...ARRIVES })
      // The menu: the last section's own link.
      await page.locator('[data-menu-item="data"]').click()
      await expect
        .poll(() => page.locator('[data-menu-item="data"]').getAttribute('aria-current'))
        .toBe('location')
    } finally {
      await closePage(page)
    }
  }, 90_000)

  it('the amber dot → its setting; the Billing page → Billing settings; Add a provider', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await patient(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await page
        .locator('[data-setting-id="advanced.about"]')
        .waitFor({ state: 'attached', ...ARRIVES })
      await setDailyCap(page)
      await page.getByRole('button', { name: 'Back to the app' }).click()

      // The dot in the menu, clicked as the page is still going up.
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await page.locator('[data-attention="billing"]').click()
      await page.locator('[data-setting-id="billing.daily-cap"][data-highlighted]').waitFor(ARRIVES)
      expect(await inView(page, 'billing.daily-cap')).toBe(true)

      // The Billing page's own link.
      await page.getByRole('button', { name: 'Back to the app' }).click()
      await side(page)
        .getByRole('button', { name: /^Billing/ })
        .click()
      await page.getByRole('button', { name: 'Billing settings' }).click()
      await page.locator('[data-setting-id="billing.credit"][data-highlighted]').waitFor(ARRIVES)
      expect(await inView(page, 'billing.credit')).toBe(true)

      // "Add a provider" in the model picker.
      await page.getByRole('button', { name: 'Back to the app' }).click()
      await page.keyboard.press('Control+n')
      await page.locator('[data-model-picker]').first().click()
      await page.getByRole('button', { name: 'Add a provider' }).click()
      await page.locator('[data-settings-section="account"]').waitFor()
      await expect
        .poll(() => page.locator('[data-menu-item="account"]').getAttribute('aria-current'))
        .toBe('location')
    } finally {
      await closePage(page)
    }
  }, 90_000)
})
