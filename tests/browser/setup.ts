// The browser tests' app page: the real renderer (App) over the in-memory
// window.studio (stub-api.ts), served by Vite to headless Chromium.

import type { Browser, Page } from 'playwright'
import type { ViteDevServer } from 'vite'
import { launchBrowser, startHarness, trackPage, waitReady } from '../browser-harness'
import type { StubOptions } from './types'

const HARNESS = `
import React from 'react'
import { createRoot } from 'react-dom/client'
import { installStubApi } from '/tests/browser/stub-api.ts'
import { App } from '/src/renderer/src/App.tsx'
import '/src/renderer/src/styles.css'
const opts = JSON.parse(new URLSearchParams(location.search).get('opts') || '{}')
installStubApi(opts)
// StrictMode, as in src/renderer/src/main.tsx: it mounts effects and refs twice,
// which once left every gallery tile without its picture in npm run dev.
createRoot(document.getElementById('root')).render(
  React.createElement(React.StrictMode, null, React.createElement(App))
)
`

export interface Harness {
  server: ViteDevServer
  origin: string
  browser: Browser | undefined
  pagesOpened: number
}

export async function startApp(name: string): Promise<Harness> {
  const { server, origin } = await startHarness({ virtualId: `virtual:${name}`, harness: HARNESS })
  return { server, origin, browser: await launchBrowser(), pagesOpened: 0 }
}

export async function stopApp(h: Harness | undefined): Promise<void> {
  await h?.browser?.close()
  await h?.server.close()
}

/** A fresh page with the app loaded (the first page of a file may wait for Vite). */
export async function openApp(h: Harness, opts: StubOptions = {}): Promise<Page> {
  const context = await h.browser!.newContext({
    viewport: { width: 1280, height: 820 },
    reducedMotion: 'reduce'
  })
  const page = trackPage(await context.newPage(), h.origin)
  // The first page waits for Vite's first transform; later ones are quick.
  page.setDefaultTimeout(h.pagesOpened++ === 0 ? 60_000 : 15_000)
  await page.goto(`${h.origin}/?opts=${encodeURIComponent(JSON.stringify(opts))}`)
  await waitReady(page, page.locator('[data-loaded]'))
  page.setDefaultTimeout(5_000)
  return page
}

/**
 * Settings has every section on the page. It arrives in steps (two sections,
 * then one per task), so a test that uses a later section waits for this
 * first. No limit of its own: only the test's.
 */
export async function settingsArrived(page: Page): Promise<void> {
  await page.locator('main[data-all-sections]').waitFor({ timeout: 0 })
}

export async function closePage(page: Page | undefined): Promise<void> {
  await page?.context().close()
}
