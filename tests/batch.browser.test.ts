// Browser test: the Batch page and Settings → Batch (Phase 15), with the
// stub API (tests/browser/stub-batch.ts): no network, no files. Estimates and
// sends are held until the test lets them through (race-free).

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
  h = await startApp('batch-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Stub = {
  calls: { name: string; args: unknown[] }[]
  batch: {
    planHold: (() => void)[] | null
    sendHold: (() => void)[] | null
    importProblems: { row: number; id: string; problem: string }[] | null
    blocks: { scope: string; label: string; message: string }[]
  }
}

const calls = async (page: Page, name: string): Promise<unknown[][]> =>
  (await page.evaluate(() => (globalThis as unknown as { stub: Stub }).stub.calls))
    .filter((c) => c.name === name)
    .map((c) => c.args)

const side = (page: Page) => page.locator('[data-main-sidebar]')
const batchPage = (page: Page) => page.getByRole('main', { name: 'Batch' })

async function openBatch(page: Page): Promise<void> {
  await side(page)
    .getByRole('button', { name: /^Batch/ })
    .click()
  await batchPage(page).waitFor()
}

describe('the Batch page', () => {
  it('asks for the main folder first; Settings → Batch chooses it and shows the batch budget', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h)
    try {
      await openBatch(page)
      await batchPage(page).locator('[data-batch-to-settings]').click()
      await settingsArrived(page)
      const row = page.locator('[data-setting-id="batch.folder"]')
      await row.waitFor()
      expect(await row.locator('[data-batch-folder]').textContent()).toBe('Not chosen yet')
      await row.getByRole('button', { name: 'Choose folder…' }).click()
      await expect
        .poll(() => row.locator('[data-batch-folder]').textContent())
        .toBe('C:\\Users\\alex\\Documents\\Recipe batches')
      const budget = page.locator('[data-setting-id="batch.budget"] [data-batch-budget]')
      expect(await budget.getByLabel('Batch budget amount').inputValue()).toMatch(/25/)
      // Always on and always a hard stop: no checkbox and no switch, only the amount.
      expect(await budget.getByLabel('Batch budget: hard stop').count()).toBe(0)
      expect(await budget.getByRole('switch').count()).toBe(0)
      expect(await budget.textContent()).toMatch(/Always on and always a hard stop/)
      await page.getByRole('button', { name: 'Back to the app' }).click()
      await openBatch(page)
      await batchPage(page).getByText('No batch job yet').waitFor()
    } finally {
      await closePage(page)
    }
  })

  it('makes a job (never over an existing folder), imports a CSV with the columns mapped, and pages the rows', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await openBatch(page)
      const main = batchPage(page)
      await main.locator('[data-batch-new]').click()
      await main.locator('[data-batch-new-name]').fill('Taken')
      await main.locator('[data-batch-create]').click()
      await page.getByText('No job made').waitFor()
      await main.locator('[data-batch-new-name]').fill('Recipe test B')
      await main.locator('[data-batch-create]').click()
      await main.locator('[data-batch-title]', { hasText: 'Recipe test B' }).waitFor()
      // Import: recipe_id isn't matched by name, so it's chosen here.
      await main.locator('[data-batch-pick-csv]').click()
      const mapping = main.locator('[data-batch-mapping]')
      await mapping.waitFor()
      expect(await main.locator('[data-batch-import-run]').isDisabled()).toBe(true)
      await mapping.getByLabel('Column for recipe_id').click()
      await page.getByRole('option', { name: 'Recipe ID' }).click()
      await main.locator('[data-batch-import-run]').click()
      await page.getByText('Imported 120 recipes').waitFor()
      const [args] = await calls(page, 'batchImport')
      expect(args[2]).toEqual({
        recipe_id: 'Recipe ID',
        title: 'title',
        visual_description: 'visual_description',
        ingredient_names: 'ingredient_names'
      })
      const table = main.locator('[data-batch-rows]')
      await expect.poll(() => table.locator('[data-batch-row]').count()).toBe(100)
      await main.locator('[data-batch-rows-next]').click()
      await expect.poll(() => table.locator('[data-batch-row]').count()).toBe(20)
      expect(await table.locator('[data-batch-row]').first().getAttribute('data-batch-row')).toBe(
        'RS-000101'
      )
    } finally {
      await closePage(page)
    }
  })

  it('a refused import lists the rows to fix and changes nothing', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: Stub }).stub.batch.importProblems = [
          { row: 4, id: '', problem: 'empty ID' },
          { row: 9, id: 'rs-000002', problem: 'the same ID as row 2 (ignoring case)' }
        ]
      })
      await openBatch(page)
      const main = batchPage(page)
      await main.locator('[data-batch-pick-csv]').click()
      await main.getByLabel('Column for recipe_id').click()
      await page.getByRole('option', { name: 'Recipe ID' }).click()
      await main.locator('[data-batch-import-run]').click()
      const problems = main.locator('[data-batch-problems]')
      await problems.waitFor()
      expect(await problems.textContent()).toContain('Not imported: 2 rows to fix')
      expect(await problems.locator('[data-batch-problem-row="9"]').textContent()).toBe(
        'Row 9 (rs-000002): the same ID as row 2 (ignoring case)'
      )
    } finally {
      await closePage(page)
    }
  })

  it('a chunk: estimate first (held), then your OK, then it’s sent; Cancel says what’s charged', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await openBatch(page)
      const main = batchPage(page)
      // The job is locked after its first chunk: style, model, quality and template can't change.
      await main.locator('[data-batch-locked]').waitFor()
      expect(await main.locator('[data-batch-template]').isDisabled()).toBe(true)
      expect(await main.locator('[data-batch-thumb]').count()).toBe(6)
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: Stub }).stub.batch.planHold = []
      })
      await main.locator('[data-batch-size]').fill('20')
      await main.locator('[data-batch-estimate-next]').click()
      await expect.poll(async () => (await calls(page, 'batchPlan')).length).toBe(1)
      // Held: nothing shown and nothing sent yet.
      expect(await main.locator('[data-batch-estimate]').count()).toBe(0)
      await page.evaluate(() => {
        const s = (globalThis as unknown as { stub: Stub }).stub.batch
        const held = s.planHold ?? []
        s.planHold = null
        for (const r of held) r()
      })
      const est = main.locator('[data-batch-estimate]')
      await est.waitFor()
      expect(await est.locator('[data-batch-estimate-usd]').textContent()).toBe('$0.07')
      expect(await calls(page, 'batchSend')).toEqual([])
      // Batch spend is treated as billed to card (the whole bound), said so in both places.
      expect(await est.locator('[data-batch-card]').textContent()).toBe(
        'About $0.09 of this is treated as billed to your card.'
      )
      await est.locator('[data-batch-send]').click()
      const dialog = page.getByRole('alertdialog')
      const confirm = await dialog.locator('[data-batch-confirm]').textContent()
      expect(confirm).toContain('20 images')
      expect(confirm).toContain('About $0.09 treated as billed to your card')
      expect(confirm).not.toMatch(/\d is billed to your card|\d billed to your card/)
      await dialog.getByRole('button', { name: /^Send \(about/ }).click()
      await main.locator('[data-batch-open="submitted"]').waitFor()
      const [sent] = await calls(page, 'batchSend')
      expect(sent).toEqual(['job-recipe-test-a', { kind: 'next', size: 20 }, 'tok-next-20'])
      await main.locator('[data-batch-cancel]').click()
      const cancel = page.getByRole('alertdialog')
      expect(await cancel.textContent()).toContain('still charged')
      await cancel.getByRole('button', { name: 'Cancel the chunk' }).click()
      await expect.poll(async () => (await calls(page, 'batchCancel')).length).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('a budget’s hard stop blocks the chunk and says which budget', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await page.evaluate(() => {
        ;(globalThis as unknown as { stub: Stub }).stub.batch.blocks = [
          {
            scope: 'openai',
            label: 'OpenAI',
            message:
              'It would go over your OpenAI budget of $10 (used: $9.90, this chunk: up to $0.09). Raise it in Settings → Billing & budget, or send a smaller chunk.'
          }
        ]
      })
      await openBatch(page)
      const main = batchPage(page)
      await main.locator('[data-batch-estimate-next]').click()
      const blocked = main.locator('[data-batch-blocked="openai"]')
      await blocked.waitFor()
      expect(await blocked.textContent()).toContain(
        'OpenAI budget: It would go over your OpenAI budget of $10'
      )
      expect(await main.locator('[data-batch-send]').isDisabled()).toBe(true)
    } finally {
      await closePage(page)
    }
  })

  it('unknown recipes go again only with “Send these again”, with the one resend warning', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await page.evaluate(() => {
        const s = (
          globalThis as unknown as {
            stub: { batch: { rows: Record<string, { status: string }[]> } }
          }
        ).stub.batch
        for (const r of s.rows['job-recipe-test-a'].slice(6, 8)) r.status = 'unknown'
      })
      await openBatch(page)
      const main = batchPage(page)
      const again = main.locator('[data-batch-again]')
      expect(await again.textContent()).toContain('Send these again (2)')
      await again.click()
      const warning = main.locator('[data-batch-again-warning]')
      await warning.waitFor()
      // One warning for every resend, always "may be paid twice".
      expect(await warning.textContent()).toBe(
        'These recipes were sent before, so they may be paid twice.'
      )
      const [plan] = await calls(page, 'batchPlan')
      expect(plan[1]).toEqual({ kind: 'again' })
      expect(await main.locator('[data-batch-filter="unknown"]').textContent()).toContain('(2)')
    } finally {
      await closePage(page)
    }
  })

  it('Resolve… on an unknown chunk says to check OpenAI’s Batches page first', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await page.evaluate(() => {
        const s = (
          globalThis as unknown as {
            stub: { batch: { chunks: Record<string, Record<string, unknown>[]> } }
          }
        ).stub.batch
        s.chunks['job-recipe-test-a'] = [
          {
            id: 'c-unknown',
            seq: 1,
            kind: 'next',
            count: 2,
            state: 'unknown',
            estimate: 0.007,
            bound: 0.009,
            createdAt: Date.now()
          }
        ]
      })
      await openBatch(page)
      await batchPage(page).locator('[data-batch-resolve="1"]').click()
      const dialog = page.getByRole('alertdialog')
      await dialog.waitFor()
      expect(await dialog.textContent()).toContain('First check OpenAI’s Batches page')
      await dialog.getByRole('button', { name: 'Resolve' }).click()
      await expect.poll(async () => (await calls(page, 'batchResolve')).length).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('a job whose record can’t be read is stopped: it says so and offers nothing to send', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await page.evaluate(() => {
        const s = (
          globalThis as unknown as { stub: { batch: { stopped: Record<string, string> } } }
        ).stub.batch
        s.stopped['job-recipe-test-a'] = 'This job’s record can’t be read, so the job is stopped.'
      })
      await openBatch(page)
      const main = batchPage(page)
      expect(await main.locator('[data-batch-stopped]').textContent()).toContain('is stopped')
      expect(await main.locator('[data-batch-estimate-next]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('Resolve… is offered for a stopped job’s chunk still at OpenAI, and the page says why', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await page.evaluate(() => {
        const s = (
          globalThis as unknown as {
            stub: {
              batch: {
                stopped: Record<string, string>
                chunks: Record<string, Record<string, unknown>[]>
              }
            }
          }
        ).stub.batch
        s.stopped['job-recipe-test-a'] = 'This job is stopped: its log is damaged.'
        s.chunks['job-recipe-test-a'] = [
          {
            id: 'c-open',
            seq: 1,
            kind: 'next',
            count: 2,
            state: 'submitted',
            estimate: 0.007,
            bound: 0.009,
            createdAt: Date.now()
          }
        ]
      })
      await openBatch(page)
      await batchPage(page).locator('[data-batch-resolve="1"]').click()
      const dialog = page.getByRole('alertdialog')
      await dialog.waitFor()
      expect(await dialog.textContent()).toContain('First check OpenAI’s Batches page')
      await dialog.getByRole('button', { name: 'Resolve' }).click()
      await expect.poll(async () => (await calls(page, 'batchResolve')).length).toBe(1)
    } finally {
      await closePage(page)
    }
  })

  it('a stopped job can be set aside, after a warning about batches still at OpenAI', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await page.evaluate(() => {
        const s = (
          globalThis as unknown as { stub: { batch: { stopped: Record<string, string> } } }
        ).stub.batch
        s.stopped['job-recipe-test-a'] = 'This job is stopped: its log is damaged.'
      })
      await openBatch(page)
      const main = batchPage(page)
      await main.locator('[data-batch-set-aside-button]').click()
      const dialog = page.getByRole('alertdialog')
      await dialog.waitFor()
      const text = await dialog.textContent()
      expect(text).toContain('This job will never send again.')
      expect(text).toContain(
        "Any of its batches already at OpenAI may still finish and be charged: check OpenAI's Batches page."
      )
      await dialog.getByRole('button', { name: 'Set aside' }).click()
      await expect.poll(async () => (await calls(page, 'batchSetAside')).length).toBe(1)
      await main.locator('[data-batch-set-aside]').waitFor()
      expect(await main.locator('[data-batch-set-aside-button]').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('Redo selected with an unknown recipe says it may be paid twice (never “never sent twice”)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await page.evaluate(() => {
        const s = (
          globalThis as unknown as {
            stub: { batch: { rows: Record<string, { status: string }[]> } }
          }
        ).stub.batch
        s.rows['job-recipe-test-a'][6].status = 'unknown'
      })
      await openBatch(page)
      const main = batchPage(page)
      await main.locator('[data-batch-filter="unknown"]').click()
      await main.getByLabel('Select RS-000007').click()
      await main.locator('[data-batch-redo]').click()
      const warning = main.locator('[data-batch-again-warning]')
      await warning.waitFor()
      expect(await warning.textContent()).toBe(
        'These recipes were sent before, so they may be paid twice.'
      )
      await main.locator('[data-batch-send]').click()
      const dialog = page.getByRole('alertdialog')
      await dialog.waitFor()
      expect(await dialog.textContent()).toContain('may be paid twice')
      expect(await dialog.textContent()).not.toContain('never sent twice')
    } finally {
      await closePage(page)
    }
  })

  it('Redo selected estimates only the chosen rows', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await openBatch(page)
      const main = batchPage(page)
      await main.locator('[data-batch-filter="done"]').click()
      await main.getByLabel('Select RS-000002').click()
      await main.getByLabel('Select RS-000004').click()
      await main.locator('[data-batch-redo]').click()
      await main.locator('[data-batch-estimate]').waitFor()
      const [plan] = await calls(page, 'batchPlan')
      expect(plan[1]).toEqual({ kind: 'redo', ids: ['RS-000002', 'RS-000004'] })
      expect(await main.locator('[data-batch-estimate]').textContent()).toContain('2 images')
    } finally {
      await closePage(page)
    }
  })
})

describe('Move job to Trash (1.8.1)', () => {
  it('a job with a chunk at OpenAI can’t go, and says why', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await page.evaluate(() => {
        const s = (
          globalThis as unknown as {
            stub: { batch: { chunks: Record<string, { state: string; status?: string }[]> } }
          }
        ).stub.batch
        s.chunks['job-recipe-test-a'][0].state = 'submitted'
        s.chunks['job-recipe-test-a'][0].status = 'in_progress'
      })
      await openBatch(page)
      const main = batchPage(page)
      const button = main.locator('[data-batch-trash]')
      await button.waitFor()
      expect(await button.isDisabled()).toBe(true)
      expect(await main.locator('[data-batch-trash-block]').textContent()).toBe(
        'A chunk is still at OpenAI or being saved: wait until it’s done.'
      )
      expect(await button.getAttribute('aria-describedby')).toBe('trash-block-job-recipe-test-a')
      expect(await calls(page, 'batchTrash')).toEqual([])
    } finally {
      await closePage(page)
    }
  })

  it('while a final check is writing its report, Move job to Trash is disabled and says why', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await openBatch(page)
      const main = batchPage(page)
      const button = main.locator('[data-batch-trash]')
      await button.waitFor()
      expect(await button.isDisabled()).toBe(false)
      await page.evaluate(() => {
        ;(
          globalThis as unknown as { stub: { batch: { checkHold: unknown[] } } }
        ).stub.batch.checkHold = []
      })
      await main.locator('[data-batch-check]').click()
      await expect.poll(async () => (await calls(page, 'batchCheck')).length).toBe(1)
      // Held: the report is being written.
      await expect.poll(() => button.isDisabled()).toBe(true)
      expect(await main.locator('[data-batch-trash-block]').textContent()).toBe(
        'Its results.csv or check report is being written: try again in a moment.'
      )
      await page.evaluate(() => {
        const s = (
          globalThis as unknown as { stub: { batch: { checkHold: (() => void)[] | null } } }
        ).stub.batch
        const held = s.checkHold ?? []
        s.checkHold = null
        for (const r of held) r()
      })
      await expect.poll(() => button.isDisabled()).toBe(false)
      expect(await main.locator('[data-batch-trash-block]').count()).toBe(0)
      expect(await calls(page, 'batchTrash')).toEqual([])
    } finally {
      await closePage(page)
    }
  })

  it('asks first (folder untouched, money counted, what Empty Trash does), then it’s in the Trash and Restore brings it back', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { batchJob: true })
    try {
      await openBatch(page)
      const main = batchPage(page)
      const button = main.locator('[data-batch-trash]')
      await button.waitFor()
      expect(await button.isDisabled()).toBe(false)
      expect(await main.locator('[data-batch-trash-block]').count()).toBe(0)
      await button.click()
      const dialog = page.getByRole('alertdialog')
      await dialog.waitFor()
      const text = await dialog.textContent()
      expect(text).toContain('Move “Recipe test A” to the Trash?')
      expect(text).toContain('Nothing in its folder is moved, renamed or deleted')
      expect(text).toContain('Its spending stays counted in Billing and the batch budget')
      expect(text).toContain(
        'Emptying the Trash later only removes it from the Trash list; the app keeps its small records, and never touches its folder: that’s yours to delete by hand.'
      )
      expect(await calls(page, 'batchTrash')).toEqual([])
      await dialog.getByRole('button', { name: 'Move to Trash' }).click()
      await main.getByText('No batch job yet').waitFor()
      expect(await calls(page, 'batchTrash')).toEqual([['job-recipe-test-a']])
      // The page never asks again for the job it just moved (its change event comes first).
      expect(await calls(page, 'batchAskedInTrash')).toEqual([])

      await side(page)
        .getByRole('button', { name: /^Trash/ })
        .click()
      const item = page.locator('[data-trash-item="trash-batch-job-recipe-test-a"]')
      await item.waitFor()
      expect(await item.textContent()).toContain('Batch job “Recipe test A”')
      // Empty Trash says a batch job is only taken off the list.
      await item.locator('[data-delete-forever]').click()
      const del = page.getByRole('alertdialog')
      expect(await del.locator('[data-delete-batch-jobs]').textContent()).toContain(
        '1 batch job: only taken off this list.'
      )
      await del.getByRole('button', { name: 'Cancel' }).click()
      await del.waitFor({ state: 'hidden' })
      await item.locator('[data-restore]').click()
      await item.waitFor({ state: 'detached' })
      await openBatch(page)
      expect(await main.locator('[data-batch-title]').textContent()).toBe('Recipe test A')
    } finally {
      await closePage(page)
    }
  })
})
