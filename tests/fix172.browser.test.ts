// Browser tests (1.7.2) over the in-memory stub. A link the app won't open
// (a scheme react-markdown blanks, such as sandbox:) says "Link not opened"
// as a refused one does, and asks nothing of the main process; an https link
// still goes to it (the main process decides, unchanged).

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Page } from 'playwright'
import { unavailableReason } from './browser-harness'
import { closePage, openApp, startApp, stopApp, type Harness } from './browser/setup'

let h: Harness | undefined
beforeAll(async () => {
  h = await startApp('fix172-browser')
})
afterAll(async () => {
  await stopApp(h)
})

type Call = { name: string; args: unknown[] }
type Stub = { stub: { calls: Call[] } }
const calls = (page: Page, name: string): Promise<Call[]> =>
  page.evaluate((n) => (globalThis as unknown as Stub).stub.calls.filter((c) => c.name === n), name)

describe('links in a reply', () => {
  it('a sandbox: link says "Link not opened"; an https link still goes to the main process', async ({
    skip
  }) => {
    if (!h?.browser) return skip(unavailableReason)
    const page = await openApp(h, {
      replyText:
        'Saved as [img_1.png](sandbox:/mnt/data/img_1.png). See [the docs](https://platform.openai.com/docs).'
    })
    try {
      await page.locator('[data-main-sidebar]').getByText('Cozy reading nook').click()
      const reply = page.locator('[data-message-id="m-a4"]')
      await reply.getByText('img_1.png').click()
      await expect
        .poll(() => page.locator('[data-sonner-toast]').first().textContent())
        .toContain('Link not opened')
      await expect
        .poll(() => page.locator('[data-sonner-toast]').first().textContent())
        .toContain('Only the providers’ own pages open from here.')
      expect(await calls(page, 'openExternal')).toEqual([])
      await reply.getByText('the docs').click()
      await expect
        .poll(() => calls(page, 'openExternal'))
        .toEqual([{ name: 'openExternal', args: ['https://platform.openai.com/docs'] }])
    } finally {
      await closePage(page)
    }
  })
})
