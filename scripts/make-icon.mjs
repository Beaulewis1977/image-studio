// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
// Renders resources/icon.svg to resources/icon.png (512x512) with Playwright's Chromium
// (or Chrome / Edge when Playwright's own Chromium isn't installed).
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const svg = await readFile(join(root, 'resources', 'icon.svg'), 'utf8')
let browser
for (const channel of [undefined, 'chrome', 'msedge']) {
  try {
    browser = await chromium.launch(channel ? { channel } : {})
    break
  } catch {
    // try the next one
  }
}
if (!browser) throw new Error('No Chromium, Chrome or Edge found to render the icon.')
const page = await browser.newPage({ viewport: { width: 512, height: 512 } })
await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`)
await page
  .locator('svg')
  .screenshot({ path: join(root, 'resources', 'icon.png'), omitBackground: true })
await browser.close()
console.log('wrote resources/icon.png')
