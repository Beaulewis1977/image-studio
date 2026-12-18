// Accessibility (Phase 8): axe-core on the main screens, in the light and
// dark themes. Serious and critical problems fail (missing names, contrast,
// labels, ARIA). The stub API only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'
import { check } from './browser/axe'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('a11y-browser')
})
afterAll(async () => {
  await stopApp(h)
})

async function theme(page: Page, which: 'Light theme' | 'Dark theme'): Promise<void> {
  await page.keyboard.press('Control+k')
  await page.getByRole('option', { name: which }).click()
}

describe('accessibility of the main screens', () => {
  for (const mode of ['Light theme', 'Dark theme'] as const)
    it(`no serious problems (${mode.toLowerCase()})`, async ({ skip }) => {
      if (!h?.browser) return skip(unavailableReason)
      const page = await openApp(h, { fileFolders: true })
      try {
        await theme(page, mode)
        const side = page.locator('[data-main-sidebar]')
        const problems: string[] = []
        problems.push(...(await check(page, 'Home')))
        await side.getByText('Cozy reading nook').click()
        problems.push(...(await check(page, 'Chat')))
        await side.getByRole('button', { name: /^Gallery/ }).click()
        await page.locator('[data-gallery-grid] [role="gridcell"]').first().waitFor()
        problems.push(...(await check(page, 'Gallery')))
        await side.getByRole('button', { name: /^Files/ }).click()
        await page.locator('[data-files-list]').waitFor()
        problems.push(...(await check(page, 'Files')))
        await side.getByRole('button', { name: /^Billing/ }).click()
        problems.push(...(await check(page, 'Billing')))
        await side.getByText('Brand kit').first().click()
        problems.push(...(await check(page, 'Project')))
        await side.getByRole('button', { name: /^Trash/ }).click()
        problems.push(...(await check(page, 'Trash')))
        await page.keyboard.press('Control+,')
        await page.locator('[data-settings-section]').first().waitFor()
        problems.push(...(await check(page, 'Settings')))
        await page.keyboard.press('Control+k')
        problems.push(...(await check(page, 'Command palette')))
        expect(problems, problems.join('\n')).toEqual([])
      } finally {
        await closePage(page)
      }
    })
})
