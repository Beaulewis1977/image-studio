// Browser test: Settings → File access (Phase 12a) over the in-memory stub
// (tests/browser/stub-files.ts): no disk, no folder picker, no network. The
// approved folders with their state, Add folder… (approved or refused, with
// why), Remove with Undo, never reset, found by search, the amber dot for a
// paused folder, and the access log (filter, Refused only, Clear asks first).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import type { FilesStubState } from './browser/stub-files'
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
  h = await startApp('file-access-settings')
})
afterAll(async () => {
  await stopApp(h)
})

type Stub = { files: FilesStubState; calls: { name: string; args: unknown[] }[] }

const setFiles = (page: Page, fn: string): Promise<void> =>
  page.evaluate(
    // The stub's files state, changed by the test (the folder picker's answer, a state).
    (code) => {
      const files = (globalThis as unknown as { stub: Stub }).stub.files
      new Function('files', code)(files)
    },
    fn
  )

async function openFileAccess(page: Page): Promise<void> {
  await page.keyboard.press('Control+,')
  await settingsArrived(page)
  await page.locator('[data-setting-id="files.folders"]').scrollIntoViewIfNeeded()
}

const rows = (page: Page) => page.locator('[data-setting-id="files.folders"] [data-folder-id]')

describe('Settings → File access', () => {
  it('lists the approved folders; Add folder… approves one or says why not; Remove asks first, no Undo', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await openFileAccess(page)
      await expect.poll(() => rows(page).count()).toBe(2)
      expect(await rows(page).first().textContent()).toContain('C:\\Users\\alex\\Pictures\\Art')
      await setFiles(page, `files.nextApprove = { name: 'Cards 2027', path: 'D:\\\\Cards 2027' }`)
      await page.locator('[data-approve-folder]').click()
      await expect.poll(() => rows(page).count()).toBe(3)
      await page.getByText('Cards 2027 is approved (read-only)').waitFor()
      // A refused folder: why, and nothing added.
      await setFiles(page, `files.nextApprove = { refuse: 'Windows can’t be approved.' }`)
      await page.locator('[data-approve-folder]').click()
      await page.getByText('Windows can’t be approved.').waitFor()
      expect(await rows(page).count()).toBe(3)
      const folderCalls = async (): Promise<string[]> =>
        (await page.evaluate(() => (globalThis as unknown as { stub: Stub }).stub.calls))
          .map((c) => c.name)
          .filter((n) => n === 'approveFolder' || n === 'removeFolder')
      // Remove asks first: Cancel keeps it (nothing was asked of the main process).
      await page.getByRole('button', { name: 'Remove Art', exact: true }).click()
      const ask = page.getByRole('alertdialog')
      await ask.getByText('Remove access to Art?').waitFor()
      await ask.getByText('Your files aren’t touched.', { exact: false }).waitFor()
      await ask.getByRole('button', { name: 'Cancel' }).click()
      await ask.waitFor({ state: 'hidden' })
      expect(await rows(page).count()).toBe(3)
      expect(await folderCalls()).not.toContain('removeFolder')
      // Remove, confirmed: gone, and no Undo (adding it again uses the picker).
      await page.getByRole('button', { name: 'Remove Art', exact: true }).click()
      await ask.locator('[data-confirm]').click()
      await expect.poll(() => rows(page).count()).toBe(2)
      await page.getByText('Its files stay where they are.', { exact: false }).waitFor()
      expect(await page.getByRole('button', { name: 'Undo', exact: true }).count()).toBe(0)
      expect(await folderCalls()).toEqual(['approveFolder', 'approveFolder', 'removeFolder'])
    } finally {
      await closePage(page)
    }
  })

  it('a removal whose save fails says it may come back after a restart', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await openFileAccess(page)
      await expect.poll(() => rows(page).count()).toBe(2)
      await setFiles(page, `files.removeUnsaved = true`)
      await page.getByRole('button', { name: 'Remove Art', exact: true }).click()
      await page.getByRole('alertdialog').locator('[data-confirm]').click()
      await page.getByText('Couldn’t save: it may come back after a restart').waitFor()
      // Removed for now all the same.
      await expect.poll(() => rows(page).count()).toBe(1)
      expect(await page.getByText('Art was removed from File access').count()).toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('“The AI may read” starts off on every folder; on and off ask the main process; a failed save says so (Phase 12b)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await openFileAccess(page)
      await expect.poll(() => rows(page).count()).toBe(2)
      const art = page.getByRole('switch', { name: 'The AI may read Art', exact: true })
      const notes = page.getByRole('switch', { name: 'The AI may read Notes', exact: true })
      expect(await art.getAttribute('aria-checked')).toBe('false')
      expect(await notes.getAttribute('aria-checked')).toBe('false')
      await art.click()
      await expect.poll(() => art.getAttribute('aria-checked')).toBe('true')
      expect(await notes.getAttribute('aria-checked')).toBe('false')
      await art.click()
      await expect.poll(() => art.getAttribute('aria-checked')).toBe('false')
      const aiCalls = (
        await page.evaluate(() => (globalThis as unknown as { stub: Stub }).stub.calls)
      ).filter((c) => c.name === 'setFolderAi')
      expect(aiCalls.map((c) => c.args)).toEqual([
        ['a1b2c3d4e5f60718', true],
        ['a1b2c3d4e5f60718', false]
      ])
      // Turning it on can't be saved: it says so, and stays off.
      await setFiles(page, `files.aiSaveFails = true`)
      await notes.click()
      await page.getByText('It couldn’t be saved, so it stays off.', { exact: false }).waitFor()
      await expect.poll(() => notes.getAttribute('aria-checked')).toBe('false')
    } finally {
      await closePage(page)
    }
  })

  it('a folder in OneDrive: its switch can’t be turned on, and its note says why (Phase 12b)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await setFiles(page, `files.folders[1].aiNote = 'The AI can’t read a folder in OneDrive.'`)
      await openFileAccess(page)
      const notes = page.getByRole('switch', { name: 'The AI may read Notes', exact: true })
      await expect.poll(() => notes.isDisabled()).toBe(true)
      expect(await notes.getAttribute('aria-checked')).toBe('false')
      expect(await page.locator('[data-ai-note]').allTextContents()).toEqual([
        'The AI can’t read a folder in OneDrive.'
      ])
      expect(
        await page.getByRole('switch', { name: 'The AI may read Art', exact: true }).isDisabled()
      ).toBe(false)
    } finally {
      await closePage(page)
    }
  })

  it('nothing here is ever reset, and search finds it', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await openFileAccess(page)
      const section = page.locator('[data-setting-id^="files."]')
      expect(await section.count()).toBe(2)
      expect(await section.locator('[aria-label^="Reset"]').count()).toBe(0)
      expect(await page.locator('[data-setting-id^="files."][data-changed]').count()).toBe(0)
      const search = page.locator('[data-settings-sidebar] [data-settings-search]')
      await search.fill('approved folders')
      await expect
        .poll(() => page.locator('[data-setting-id="files.folders"]').isVisible())
        .toBe(true)
      expect(await page.locator('[data-setting-id="general.theme"]').isVisible()).toBe(false)
      await search.fill('access log')
      await expect.poll(() => page.locator('[data-setting-id="files.log"]').isVisible()).toBe(true)
    } finally {
      await closePage(page)
    }
  })

  it('a paused folder says why, with an amber dot in the menu', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await setFiles(
        page,
        `files.folders[1].state = 'paused'; files.folders[1].problem = 'This folder isn’t where it was when you approved it.'`
      )
      await openFileAccess(page)
      await page.locator('[data-attention="files"]').waitFor()
      expect(await page.locator('[data-attention="files"]').getAttribute('aria-label')).toContain(
        'Notes isn’t where it was when you approved it'
      )
      expect(await rows(page).nth(1).textContent()).toContain('Paused')
    } finally {
      await closePage(page)
    }
  })

  it('the access log: newest first, Refused only, and Clear asks first', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await setFiles(
        page,
        `files.log = [
          { t: 1, by: 'you', action: 'preview', folderId: 'a1b2c3d4e5f60718', folder: 'Art', names: ['fox.png'] },
          { t: 2, by: 'you', action: 'refused', tried: 'preview', code: 'credential', folderId: 'a1b2c3d4e5f60718', folder: 'Art', names: ['.env'] }
        ]`
      )
      await openFileAccess(page)
      const log = page.locator('[data-setting-id="files.log"]')
      const lines = log.locator('[data-log-action]')
      await expect.poll(() => lines.count()).toBe(2)
      expect(await lines.first().textContent()).toContain(
        'Refused (a preview) Art › .env: Key and credential files are never shown or read.'
      )
      expect(await lines.nth(1).textContent()).toContain('Previewed Art › fox.png')
      await log.getByRole('switch', { name: 'Refused only' }).click()
      await expect.poll(() => lines.count()).toBe(1)
      await log.getByRole('button', { name: 'Clear log…' }).click()
      await page.getByRole('alertdialog').getByRole('button', { name: 'Clear log' }).click()
      await log.locator('[data-log-empty]').waitFor()
      const s = await page.evaluate(() => (globalThis as unknown as { stub: Stub }).stub.files.log)
      expect(s).toEqual([])
    } finally {
      await closePage(page)
    }
  })

  it('the access log: a new line shows by itself, without Refresh (1.12.1)', async ({ skip }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await openFileAccess(page)
      const log = page.locator('[data-setting-id="files.log"]')
      await log.locator('[data-log-empty]').waitFor()
      await setFiles(
        page,
        `files.log = [{ t: 1, by: 'ai', action: 'read', folderId: 'a1b2c3d4e5f60718', folder: 'Art', names: ['notes.md'], sent: false }]
         for (const changed of files.logListeners) changed()`
      )
      await expect
        .poll(() => log.locator('[data-log-action]').first().textContent())
        .toContain('Read Art › notes.md · not sent')
      // Settings closed: nobody listens any more.
      await page.keyboard.press('Alt+ArrowLeft')
      await expect
        .poll(() =>
          page.evaluate(
            () => (globalThis as unknown as { stub: Stub }).stub.files.logListeners.length
          )
        )
        .toBe(0)
    } finally {
      await closePage(page)
    }
  })

  it('the AI’s lines: marked AI, what it sent where (never content), and “The AI only” (Phase 12b)', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, { fileFolders: true })
    try {
      await setFiles(
        page,
        `files.log = [
          { t: 1, by: 'you', action: 'ai-on', folderId: 'a1b2c3d4e5f60718', folder: 'Art' },
          { t: 2, by: 'ai', action: 'read', folderId: 'a1b2c3d4e5f60718', folder: 'Art', names: ['notes.md'], sent: true, chars: 1234, sha256: '${'ab'.repeat(32)}', to: 'OpenAI · GPT-6 Luna', chat: 'Fox cards' },
          { t: 3, by: 'ai', action: 'list', folderId: 'a1b2c3d4e5f60718', folder: 'Art', names: [], sent: false, chat: 'Fox cards' },
          { t: 4, by: 'ai', action: 'read', folderId: 'a1b2c3d4e5f60718', folder: 'Art', names: ['fox.png'], sent: true, chars: 180, bytes: 412000, sha256: '${'cd'.repeat(32)}', to: 'OpenAI · GPT-6 Luna', chat: 'Fox cards' }
        ]`
      )
      await openFileAccess(page)
      const log = page.locator('[data-setting-id="files.log"]')
      const lines = log.locator('[data-log-action]')
      await expect.poll(() => lines.count()).toBe(4)
      // An image: its bytes, never its line's characters.
      expect(await lines.nth(0).textContent()).toContain(
        'Read Art › fox.png · sent to OpenAI · GPT-6 Luna in Fox cards (402 KB)'
      )
      expect(await lines.nth(0).textContent()).not.toContain('characters')
      expect(await lines.nth(1).locator('[data-log-ai]').count()).toBe(1)
      expect(await lines.nth(1).textContent()).toContain('Listed Art · not sent (Fox cards)')
      expect(await lines.nth(2).textContent()).toContain(
        'Read Art › notes.md · sent to OpenAI · GPT-6 Luna in Fox cards (1,234 characters)'
      )
      expect(await lines.nth(3).locator('[data-log-ai]').count()).toBe(0)
      expect(await lines.nth(3).textContent()).toContain('The AI may read Art')
      await log.getByRole('switch', { name: 'The AI only' }).click()
      await expect.poll(() => lines.count()).toBe(3)
    } finally {
      await closePage(page)
    }
  })
})
