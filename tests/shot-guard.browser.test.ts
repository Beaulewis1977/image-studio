// The screenshots' "no real data" check on a real page (1.12.1, Codex round
// 1): a private name with &, < or quotes is escaped in the page's HTML, so
// the text as it's shown is read too.

import { createRequire } from 'node:module'
import type { Browser } from 'playwright'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchBrowser, unavailableReason } from './browser-harness'

const { pageText, realData } = createRequire(import.meta.url)('../scripts/shot-guard.cjs') as {
  pageText: () => string
  realData: (text: string, pc: { names?: string[] }) => string | null
}

let browser: Browser | undefined
beforeAll(async () => {
  browser = await launchBrowser()
})
afterAll(async () => {
  await browser?.close()
})

describe('a private name with special characters', () => {
  const names = ['Fish & Chips', 'A<B>C', 'The "Old" Mill']
  const pages: [string, string][] = [
    ['with &', '<p>My Fish &amp; Chips cards</p>'],
    ['with < and >', '<h1>a&lt;b&gt;c</h1>'],
    ['with quotes, as a placeholder', '<input placeholder="Search The &quot;Old&quot; Mill">'],
    ['typed into a field', '<textarea>Fish &amp; Chips</textarea>']
  ]
  for (const [what, html] of pages)
    it(what, async ({ skip }) => {
      if (!browser) return skip(unavailableReason)
      const context = await browser.newContext()
      try {
        const page = await context.newPage()
        await page.setContent(html)
        expect(realData(await page.evaluate(pageText), { names })).toMatch(/private list/)
        expect(realData(await page.evaluate(pageText), { names: ['Else & Co'] })).toBeNull()
      } finally {
        await context.close()
      }
    })
})
