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
// unchanged. The page says when every section is on it (data-all-sections):
// the signal tests that use a later section wait for (settingsArrived). Each
// section renders on its own (1.8.2): a change in one still shows in another
// that reads the same settings, and neither saves back the other's old values.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { SECTIONS } from '../src/shared/settings-registry'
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
  h = await startApp('settings-open-browser')
})
afterAll(async () => {
  await stopApp(h)
})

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
    const page = await openApp(h)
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
      // Not all there yet: the page doesn't say it is (tests wait for that signal).
      expect(await page.locator('main[data-all-sections]').count()).toBe(0)
      // Time moves again: the rest arrive, the last one last, and the page says so.
      await page.clock.resume()
      await settingsArrived(page)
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
    const page = await openApp(h)
    try {
      await holdClock(page)
      await openHeld(page)
      expect(await sections(page).count()).toBe(2)
      await page.getByRole('searchbox', { name: 'Search settings' }).fill('daily cap')
      await settingsArrived(page)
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

  it('End goes to the real end, even with only two sections on the page yet', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await holdClock(page)
      await openHeld(page)
      expect(await sections(page).count()).toBe(2)
      await page.keyboard.press('End')
      // A few frames: every section is on the page, and the page is at its very end.
      await page.clock.runFor(50)
      await settingsArrived(page)
      expect(await sections(page).count()).toBe(SECTIONS.length)
      const atEnd = await page.evaluate<boolean>(
        "(() => { const c = document.getElementById('settings-scroll'); return c.scrollTop + c.clientHeight >= c.scrollHeight - 2 })()"
      )
      expect(atEnd).toBe(true)
      expect(await page.locator('[data-setting-id="advanced.about"]').isVisible()).toBe(true)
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
    const page = await openApp(h)
    try {
      // All sections arrive: change the daily cap (saved as always).
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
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
      await settingsArrived(page)
      const item = page.locator('[data-setting-id="billing.daily-cap"]')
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

  it('a custom endpoint’s budget: “Changed”, Reset section and Undo, like the built-in ones', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { customProvider: true })
    const budget = async (): Promise<unknown> =>
      (
        (await saved(page)).spending as {
          providers: Record<string, { budget?: unknown } | undefined>
        }
      ).providers['custom-1']?.budget
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      const budgets = page.locator('[data-setting-id="billing.budgets"]')
      expect(await budgets.locator('[data-changed-marker]').count()).toBe(0)
      // Only the custom endpoint's budget changes: Billing says so.
      await budgets.getByRole('switch', { name: 'My server budget' }).click()
      await expect.poll(budget).toEqual({ enabled: true, usd: 100, hardStop: false })
      await expect.poll(() => budgets.locator('[data-changed-marker]').count()).toBe(1)
      expect(await page.locator('[data-changed-count="billing"]').textContent()).toBe('1 changed')
      // Reset section puts it back to the default; Undo puts it back on.
      await page.locator('[data-reset-section="billing"]').click()
      await page.getByRole('button', { name: 'Reset 1 setting' }).click()
      await expect.poll(budget).toEqual({ enabled: false, usd: 100, hardStop: false })
      await expect.poll(() => budgets.locator('[data-changed-marker]').count()).toBe(0)
      await page.getByRole('button', { name: 'Undo' }).click()
      await expect.poll(budget).toEqual({ enabled: true, usd: 100, hardStop: false })
    } finally {
      await closePage(page)
    }
  }, 90_000)

  describe('Undo of a reset puts back only what the reset left as it was', () => {
    type Budget = { enabled: boolean; usd: number; hardStop: boolean }
    const OFF: Budget = { enabled: false, usd: 100, hardStop: false }
    const custom = async (page: Page): Promise<unknown> =>
      (
        (await saved(page)).spending as {
          providers: Record<string, { budget?: unknown } | undefined>
        }
      ).providers['custom-1']?.budget
    const writes = async (page: Page): Promise<number> =>
      (
        await page.evaluate(
          () => (globalThis as unknown as { stub: { calls: { name: string }[] } }).stub.calls
        )
      ).filter((c) => c.name === 'updateSettings').length

    /**
     * "My server" budget on, then Billing's Reset section; then the clock is
     * held, so the Undo toast stays up while the test changes things.
     */
    async function turnOnThenReset(page: Page): Promise<void> {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      const budgets = page.locator('[data-setting-id="billing.budgets"]')
      await budgets.getByRole('switch', { name: 'My server budget' }).click()
      await expect.poll(() => custom(page)).toEqual({ ...OFF, enabled: true })
      await page.locator('[data-reset-section="billing"]').click()
      await page.getByRole('button', { name: 'Reset 1 setting' }).click()
      await expect.poll(() => custom(page)).toEqual(OFF)
      await holdClock(page)
      await page.getByRole('button', { name: 'Undo' }).waitFor()
    }

    it('you change it after the reset: Undo leaves your change', async ({ skip }) => {
      if (!h?.browser) return skip(unavailableReason)
      const page = await openApp(h, { customProvider: true })
      try {
        await turnOnThenReset(page)
        const budgets = page.locator('[data-setting-id="billing.budgets"]')
        await budgets.getByRole('switch', { name: 'My server budget' }).click()
        const amount = budgets.getByRole('textbox', { name: 'My server budget amount' })
        await amount.fill('50')
        await amount.press('Enter')
        await expect.poll(() => custom(page)).toEqual({ ...OFF, enabled: true, usd: 50 })
        const before = await writes(page)
        await page.getByRole('button', { name: 'Undo' }).click()
        // Time moves again (a new toast goes up on a timer): Undo has finished.
        await page.clock.resume()
        await page.getByText('Put back').waitFor()
        expect(await custom(page)).toEqual({ ...OFF, enabled: true, usd: 50 })
        expect(await writes(page)).toBe(before)
      } finally {
        await closePage(page)
      }
    }, 90_000)

    it('the endpoint is removed after the reset: Undo writes nothing for it', async ({ skip }) => {
      if (!h?.browser) return skip(unavailableReason)
      const page = await openApp(h, { customProvider: true })
      try {
        await turnOnThenReset(page)
        await page.evaluate(() =>
          (
            globalThis as unknown as { stub: { removeCustomProvider: () => void } }
          ).stub.removeCustomProvider()
        )
        // The page knows: its budget row is gone.
        await page
          .locator('[data-setting-id="billing.budgets"]')
          .getByRole('switch', { name: 'My server budget' })
          .waitFor({ state: 'detached' })
        const before = await writes(page)
        await page.getByRole('button', { name: 'Undo' }).click()
        // Time moves again (a new toast goes up on a timer): Undo has finished.
        await page.clock.resume()
        await page.getByText('Put back').waitFor()
        expect(await custom(page)).toEqual(OFF)
        expect(await writes(page)).toBe(before)
      } finally {
        await closePage(page)
      }
    }, 90_000)
  })

  it('late settings save as before: budget hard stop and the daily cap (what the stub saved)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      // All of the page has arrived before we save.
      await settingsArrived(page)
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
    await settingsArrived(page)
  }

  it('Generation → Library (Remove location); Video → Generation (GIF); Account → the page (a key)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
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
    const page = await openApp(h)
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
    const page = await openApp(h)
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
      await settingsArrived(page)
      expect(errors).toEqual([])
    } finally {
      await closePage(page)
    }
  }, 90_000)
})

describe('Back / Forward put Settings back where you were', () => {
  /**
   * Hold Settings' steps (its 1 ms timers) until released, while time and
   * frames go on: a machine too slow to put the sections on in 1.5 s.
   */
  async function holdSteps(page: Page): Promise<() => Promise<void>> {
    // A string: this file is type-checked without the DOM library.
    await page.evaluate(`(() => {
      const w = window
      const set = w.setTimeout.bind(w)
      const clear = w.clearTimeout.bind(w)
      const held = new Map()
      let next = 1e9
      w.__holding = true
      w.setTimeout = (fn, ms, ...args) => {
        if (ms !== 1 || !w.__holding) return set(fn, ms, ...args)
        const id = next++
        held.set(id, () => fn(...args))
        return id
      }
      w.clearTimeout = (id) => (held.delete(id) ? undefined : clear(id))
      w.__releaseSteps = () => {
        w.__holding = false
        const fns = [...held.values()]
        held.clear()
        for (const f of fns) f()
      }
    })()`)
    return () => page.evaluate<void>('window.__releaseSteps()')
  }
  const scroller = "document.getElementById('settings-scroll')"
  const frames =
    '(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))))()'
  const scrollTop = (page: Page): Promise<number> => page.evaluate<number>(`${scroller}.scrollTop`)

  /**
   * Settings scrolled into Advanced (the last section, now the one it remembers
   * and would jump to on its own), then left for Home.
   */
  async function scrolledThenLeft(page: Page): Promise<number> {
    await side(page).getByRole('button', { name: 'Settings' }).click()
    await settingsArrived(page)
    await page.evaluate(`(() => {
      const c = ${scroller}
      const s = document.querySelector('[data-settings-section="advanced"]')
      c.scrollTop += s.getBoundingClientRect().top - c.getBoundingClientRect().top + 50
    })()`)
    const saved = await scrollTop(page)
    expect(saved).toBeGreaterThan(1000)
    // Recorded for Back (the page's scroll event, then a frame or two), and
    // remembered by the page itself.
    await page.evaluate(frames)
    await expect
      .poll(() =>
        page.evaluate<string | null>("localStorage.getItem('studio.settings.lastSection')")
      )
      .toBe('"advanced"')
    await page.getByRole('button', { name: 'Back to the app' }).click()
    await page.getByRole('main', { name: 'Settings' }).waitFor({ state: 'detached' })
    return saved
  }

  it('Back waits for every section, however long, then puts back the place you left', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      const saved = await scrolledThenLeft(page)
      await holdClock(page)
      const release = await holdSteps(page)
      await page.keyboard.press('Alt+ArrowLeft')
      await page.clock.runFor(1)
      await page.locator('[data-settings-section="general"]').waitFor()
      // Well past 1.5 s with only two sections on the page.
      await page.clock.runFor(2_000)
      expect(await sections(page).count()).toBe(2)
      // The sections arrive: the page goes back to the exact place.
      await release()
      await page.clock.resume()
      await settingsArrived(page)
      await expect.poll(async () => Math.abs((await scrollTop(page)) - saved)).toBeLessThan(2)
    } finally {
      await closePage(page)
    }
  }, 90_000)

  it('you move down with the keyboard (Tab) while it waits (Codex): it leaves you there', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await scrolledThenLeft(page)
      await holdClock(page)
      const release = await holdSteps(page)
      await page.keyboard.press('Alt+ArrowLeft')
      await page.clock.runFor(1)
      await page.locator('[data-settings-section="general"]').waitFor()
      await page.clock.runFor(100)
      // Keyboard: focus in Settings, then Tab down until the page follows the focus.
      await page
        .locator('[data-setting-id="general.restore"]')
        .getByRole('switch', { name: 'Reopen where I left off' })
        .focus()
      for (let i = 0; i < 80 && (await scrollTop(page)) === 0; i++) await page.keyboard.press('Tab')
      let last = -1
      await expect
        .poll(async () => {
          const now = await scrollTop(page)
          const settled = now === last && now > 0
          last = now
          return settled
        })
        .toBe(true)
      const where = await scrollTop(page)
      // Every section arrives: still where you went (no restore, no jump).
      await release()
      await page.clock.resume()
      await settingsArrived(page)
      await page.evaluate(frames)
      expect(Math.abs((await scrollTop(page)) - where)).toBeLessThan(2)
    } finally {
      await closePage(page)
    }
  }, 90_000)

  it('you scroll while it waits: it stops, and never moves you from there', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await scrolledThenLeft(page)
      await holdClock(page)
      const release = await holdSteps(page)
      await page.keyboard.press('Alt+ArrowLeft')
      await page.clock.runFor(1)
      await page.locator('[data-settings-section="general"]').waitFor()
      await page.clock.runFor(100)
      // You scroll the page yourself (down a little, within what's there), and it settles.
      await page.mouse.move(640, 400)
      await page.mouse.wheel(0, 300)
      let last = -1
      await expect
        .poll(async () => {
          const now = await scrollTop(page)
          const settled = now === last && now > 0
          last = now
          return settled
        })
        .toBe(true)
      const where = await scrollTop(page)
      await release()
      await page.clock.resume()
      await settingsArrived(page)
      // A few frames later, still where you went.
      await page.evaluate(frames)
      expect(Math.abs((await scrollTop(page)) - where)).toBeLessThan(2)
    } finally {
      await closePage(page)
    }
  }, 90_000)
})

describe('links into Settings still land on their setting', () => {
  /**
   * The link's end state: the setting is on the page and in view. Waited for
   * with no limit of its own (only the test's). Its highlight lasts about 2 s,
   * so it's never waited for: any highlight still on must be this setting's.
   */
  async function landsOn(page: Page, id: string): Promise<void> {
    // Strings: this file is type-checked without the DOM library.
    await page.waitForFunction(
      `(() => {
        const el = document.querySelector('[data-setting-id="${id}"]')
        if (!el) return false
        const r = el.getBoundingClientRect()
        return r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight
      })()`,
      undefined,
      { timeout: 0 }
    )
    const lit = await page.evaluate<(string | null)[]>(
      `[...document.querySelectorAll('[data-setting-id][data-highlighted]')].map((e) => e.getAttribute('data-setting-id'))`
    )
    for (const other of lit) expect(other).toBe(id)
  }

  it('the palette → the last section; Ctrl+, ; the menu → the last section', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      // The palette: a setting in the last section (About).
      await page.keyboard.press('Control+k')
      await page.getByRole('option', { name: /Open a setting/ }).click()
      await page.keyboard.type('About')
      await page.keyboard.press('Enter')
      await landsOn(page, 'advanced.about')
      // Back out and in again with Ctrl+,: it opens, starting at the top or where it was.
      await page.getByRole('button', { name: 'Back to the app' }).click()
      await page.keyboard.press('Control+,')
      await page.getByRole('main', { name: 'Settings' }).waitFor()
      await settingsArrived(page)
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
    const page = await openApp(h)
    try {
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await settingsArrived(page)
      await setDailyCap(page)
      await page.getByRole('button', { name: 'Back to the app' }).click()

      // The dot in the menu, clicked as the page is still going up.
      await side(page).getByRole('button', { name: 'Settings' }).click()
      await page.locator('[data-attention="billing"]').click()
      await landsOn(page, 'billing.daily-cap')

      // The Billing page's own link.
      await page.getByRole('button', { name: 'Back to the app' }).click()
      await side(page)
        .getByRole('button', { name: /^Billing/ })
        .click()
      await page.getByRole('button', { name: 'Billing settings' }).click()
      await landsOn(page, 'billing.credit')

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
