/* global window, document */
// Screenshots for the docs, in fixtures mode only (sample data, the fake
// OpenAI server, fake names and paths). Adapted from Claude Session
// Dashboard's screenshot script (MIT, Copyright (c) 2026 Beau Lewis).
//
// Usage: npm run screenshots   (builds first; writes docs/screenshots/*.png)
//
// The "no real data" check: before every capture, the page's whole HTML and
// the values typed into its fields are searched for this PC's user name, home
// folder and checkout path (in any slash form), this PC's time zone (its IANA
// name and its Windows name), anything that looks like a real OpenAI or Google
// key, an email address, a tailnet other than the sample ones, and the names in
// scripts/private-names.local.txt (yours, git-ignored: one a line; a warning
// when it isn't there). The rules are in shot-guard.cjs. If any is found, the
// script stops and nothing more is saved. It reads
// text, not pixels: what's drawn on a canvas or shown in an image isn't
// checked, so look over the new shots before committing them.
//
// The app and the phone's browser run at UTC (TZ=UTC; the phone's context
// timezoneId), so no shot shows this PC's time zone (Billing's settings name
// it, and dates follow it).
//
// Each run uses its own temp fixtures folder (STUDIO_FIXTURES_DIR), removed
// at the end, so it never touches .fixtures-data or the real app data.

import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { homedir, tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron, chromium } from 'playwright'
import electronPath from 'electron'
import shotGuard from './shot-guard.cjs'

const { PRIVATE_LIST, privateNames, realData } = shotGuard

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'docs', 'screenshots')
mkdirSync(out, { recursive: true })

const user = userInfo().username
const forms = (p) => [p, p.replace(/\\/g, '/'), p.replace(/\\/g, '\\\\')]
// This PC's time zone, read here (this script runs in it; the app doesn't).
const pcZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const pcZoneName = /\(([^)]+)\)\s*$/.exec(new Date().toString())?.[1]
const names = privateNames(join(root, PRIVATE_LIST))
if (!names?.length)
  console.warn(
    `Warning: ${PRIVATE_LIST} isn't there, or is empty (one private name a line, git-ignored), so private project names aren't checked.`
  )
const pc = {
  user: user.length >= 3 ? user : undefined,
  paths: [...forms(homedir()), ...forms(root)],
  zones: [pcZone, pcZoneName].filter(
    (z) => z && !/^(etc\/)?(utc|gmt)$|coordinated universal time/i.test(z)
  ),
  names: names ?? []
}

async function assertNoRealData(win, name) {
  // A field's typed value isn't in the HTML (only its starting value is).
  const text = await win.evaluate(() =>
    [
      document.documentElement.outerHTML,
      ...[...document.querySelectorAll('input, textarea')].map((field) => field.value)
    ].join('\n')
  )
  const found = realData(text, pc)
  if (found) throw new Error(`Screenshot “${name}” would show ${found}. Nothing saved.`)
}

async function launch(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'studio-shots-'))
  const app = await electron.launch({
    executablePath: electronPath,
    args: [root, '--fixtures'],
    env: {
      ...process.env,
      STUDIO_FIXTURES: '1',
      STUDIO_FIXTURES_DIR: dir,
      TZ: 'UTC',
      ...(opts.empty ? { STUDIO_FIXTURES_EMPTY: '1' } : {})
    }
  })
  const win = await app.firstWindow()
  const problems = []
  win.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  win.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`)
  })
  // Size the real window (viewport emulation breaks reloads in Electron).
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.unmaximize()
    w.setContentSize(1440, 900)
    w.center()
  })
  await win.waitForSelector('[data-loaded]', { timeout: 30_000 })
  await win.waitForTimeout(600)
  const close = async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
  return { app, win, problems, close }
}

// SHOTS=name,name saves only those (the rest of the run still goes through).
const only = process.env.SHOTS ? process.env.SHOTS.split(',') : null

// `around`: a close-up of that element (with a margin) instead of the window.
const shot = async (win, name, { keepMouse = false, around } = {}) => {
  if (only && !only.includes(name)) return
  // Out of the way, so no hover highlight shows (unless the shot is of a menu under it).
  if (!keepMouse) await win.mouse.move(1435, 600)
  await win.waitForTimeout(350)
  await assertNoRealData(win, name)
  let clip
  if (around) {
    const b = await around.boundingBox()
    if (!b) throw new Error(`Screenshot “${name}”: its element isn't on screen.`)
    const m = 24
    const x = Math.max(0, b.x - m)
    const y = Math.max(0, b.y - m)
    clip = {
      x,
      y,
      width: Math.min(1440 - x, b.width + 2 * m),
      height: Math.min(900 - y, b.height + 2 * m)
    }
  }
  await win.screenshot({ path: join(out, `${name}.png`), ...(clip ? { clip } : {}) })
  console.log('saved', name)
}

const setTheme = async (win, theme) => {
  await win.evaluate((t) => window.studio.updateSettings({ theme: t }), theme)
  await win.reload()
  await win.waitForSelector('[data-loaded]')
  await win.waitForTimeout(500)
}

const go = async (win, view) => {
  await win.evaluate(async (v) => {
    // The renderer's store isn't on window: click the sidebar's item.
    const names = {
      home: 'New chat',
      gallery: 'Gallery',
      files: 'Files',
      batch: 'Batch',
      billing: 'Billing',
      trash: 'Trash',
      settings: 'Settings',
      archived: 'Archived'
    }
    const btn = [
      ...document.querySelectorAll('[data-main-sidebar] button, [data-back-to-app]')
    ].find((b) => b.textContent?.trim().startsWith(names[v] ?? v))
    btn?.click()
  }, view)
  await win.waitForTimeout(400)
}

/** The first of `ports` nothing listens on (127.0.0.1). */
async function freePort(ports) {
  for (const port of ports) {
    const free = await new Promise((resolve) => {
      const s = createServer()
      s.once('error', () => resolve(false))
      s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)))
    })
    if (free) return port
  }
  throw new Error(`No free local port for the phone screenshots (tried ${ports.join(', ')}).`)
}

const failures = []

// 1. The first-run setup (no key yet).
{
  const { win, problems, close } = await launch({ empty: true })
  try {
    await setTheme(win, 'dark')
    await shot(win, 'first-run')
    await win.locator('[data-key-input="api"]').fill('sk-fake-ok-screenshot0000000000')
    await win.locator('[data-key-form="api"] button[type="submit"]').click()
    await win.waitForSelector('[data-setup-step="3"]:not([data-done])')
    await win.waitForTimeout(900)
    await shot(win, 'first-run-connected')
  } finally {
    failures.push(...problems)
    await close()
  }
}

// 2. The app with sample data.
{
  const { win, problems, close } = await launch()
  try {
    for (const theme of ['dark', 'light']) {
      await setTheme(win, theme)
      const suffix = theme === 'dark' ? '' : '-light'
      await go(win, 'home')
      // Open a project's chats in the sidebar.
      const expand = win.locator('[aria-label="Expand Brand kit"]')
      if (await expand.count()) await expand.click()
      await shot(win, `home${suffix}`)

      await go(win, 'settings')
      await win.evaluate(() => document.querySelector('[data-menu-item="generation"]')?.click())
      await win.waitForTimeout(900)
      await shot(win, `settings-generation${suffix}`)

      await go(win, 'trash')
      await shot(win, `trash${suffix}`)

      // Phase 5: Billing, and a project's page.
      await go(win, 'billing')
      await win.locator('[data-credit="openai"]').waitFor()
      // OpenAI's numbers (the fake Costs API) once they're read.
      await win
        .locator('[data-credit-source]', { hasText: 'Costs API' })
        .waitFor({ timeout: 10_000 })
        .catch(() => {})
      await win.waitForTimeout(400)
      await shot(win, `billing${suffix}`)
      await win
        .locator('[data-main-sidebar] [data-sidebar-row="project:p-brand"] [data-row-main]')
        .click()
      await win.getByRole('main', { name: 'Project' }).waitFor()
      await win.waitForTimeout(500)
      await shot(win, `project${suffix}`)

      // The gallery (Phase 4): the grid, then an image's details.
      await go(win, 'gallery')
      await win.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('[data-gallery-grid] img')]
        return imgs.length > 0 && imgs.every((i) => i.complete)
      })
      await win.locator('[data-gallery-grid] [role="gridcell"]').nth(1).click()
      await win.keyboard.press('Escape')
      await shot(win, `gallery${suffix}`)
      await win.locator('[data-gallery-grid] [role="gridcell"]').nth(1).click()
      await win.keyboard.press('Enter')
      await win.locator('[data-detail-panel]').waitFor()
      await win.waitForTimeout(700)
      await shot(win, `gallery-details${suffix}`)
      await win.keyboard.press('Escape')
    }

    await setTheme(win, 'dark')
    await go(win, 'settings')
    await win.evaluate(() => document.querySelector('[data-menu-item="account"]')?.click())
    await win.waitForTimeout(900)
    await shot(win, 'settings-account')

    // A sample chat (replies, images, costs), and the Create picker in its composer.
    await go(win, 'home')
    await win
      .locator('[data-main-sidebar]')
      .locator('[data-sidebar-section="pinned"]')
      .getByText('Mascot: friendly fox barista')
      .click()
    await win.waitForSelector('[data-image-card="done"] img')
    await win.waitForTimeout(900)
    await shot(win, 'chat')

    // 1.0: the full-size viewer with its versions, Compare, the mask editor
    // and the Convert panel, all from the last image card of this chat.
    const card = win.locator('[data-image-card="done"]').last()
    await card.locator('button[aria-label="Open full size"]').first().dispatchEvent('click')
    await win.locator('[data-viewer-stage]').waitFor()
    await win.waitForTimeout(900)
    await shot(win, 'viewer')
    // compare.png is in the README: if Compare can't be opened, the run fails
    // rather than leave an old shot there.
    const compare = win.locator('[data-viewer-compare]:not([disabled])')
    try {
      await compare.waitFor({ timeout: 10_000 })
    } catch {
      throw new Error('Compare is missing or turned off in the viewer: no compare.png.')
    }
    await compare.click()
    await win.locator('[data-compare-side] img').first().waitFor()
    await win.waitForTimeout(900)
    await shot(win, 'compare')
    await win.keyboard.press('Escape')
    await win.keyboard.press('Escape')
    await win.waitForTimeout(300)
    await card.getByRole('button', { name: 'More actions' }).click()
    await win.getByRole('menuitem', { name: /Mask edit/ }).click()
    const editor = win.locator('[data-mask-editor="mask"][data-ready="true"]')
    await editor.waitFor()
    await win.keyboard.press('r')
    await win.keyboard.press('Enter')
    await win.waitForTimeout(500)
    await shot(win, 'mask-editor')
    // A painted mask asks before it's thrown away.
    await editor.getByRole('button', { name: 'Cancel' }).click()
    await editor.getByRole('button', { name: 'Discard' }).click()
    await editor.waitFor({ state: 'detached' })
    await card.getByRole('button', { name: 'More actions' }).click()
    await win
      .getByRole('menuitem', { name: /Convert/ })
      .first()
      .click()
    await win.locator('[data-convert-panel]').waitFor()
    await win.waitForTimeout(900)
    await shot(win, 'convert')
    await win.keyboard.press('Escape')
    await win.waitForTimeout(300)
    // Phase 14a: What was sent (the green-apron edit has a sample record).
    await card.getByRole('button', { name: 'More actions' }).click()
    await win.locator('[data-card-sent]').click()
    await win.locator('[data-what-was-sent]').waitFor()
    for (const s of ['Prompt', 'Skills'])
      await win.locator(`[data-sent-section="${s}"] > summary`).click()
    await win.waitForTimeout(500)
    await shot(win, 'what-was-sent')
    await win.keyboard.press('Escape')
    await win.waitForTimeout(300)

    await win.locator('[data-composer] [data-model-picker="image+video"]').click()
    await win.waitForTimeout(400)
    await shot(win, 'model-picker', { keepMouse: true })
    await win.keyboard.press('Escape')
    await win.locator('[data-style-picker]').click()
    await win.waitForTimeout(300)
    await shot(win, 'style-presets', { keepMouse: true })
    await win.keyboard.press('Escape')
    // Phase 14b: Write the prompt (Direct mode) and its Prompt card.
    await win.getByRole('radio', { name: 'Direct' }).click()
    await win.getByRole('textbox', { name: 'Message' }).fill('frog sticker for a water bottle')
    await win.locator('[data-write-prompt]').click()
    await win.locator('[data-prompt-card] [data-use-in-direct]').waitFor({ timeout: 30_000 })
    await win.waitForTimeout(600)
    await shot(win, 'prompt-helper')
    await win.getByRole('radio', { name: 'Chat', exact: true }).click()
    await go(win, 'settings')
    await win.evaluate(() => document.querySelector('[data-menu-item="billing"]')?.click())
    await win.waitForTimeout(900)
    await shot(win, 'settings-billing')
    await win.evaluate(() => document.querySelector('[data-menu-item="skills"]')?.click())
    await win.locator('[data-skills-settings] [data-skill]').first().waitFor()
    await win.waitForTimeout(900)
    await shot(win, 'settings-skills')

    await win.locator('[data-settings-search]').first().fill('transparent')
    await win.waitForTimeout(500)
    await shot(win, 'settings-search')
    await win.locator('[data-settings-search]').first().fill('')

    await go(win, 'home')
    await win.keyboard.press('Control+k')
    await win.waitForTimeout(300)
    await win.keyboard.type('set')
    await shot(win, 'command-palette')
    await win.keyboard.press('Escape')

    await go(win, 'trash')
    await win.locator('[data-empty-trash]').click()
    await win.waitForSelector('[data-delete-preview]')
    await shot(win, 'trash-empty-confirm')
    await win.keyboard.press('Escape')

    await win.keyboard.press('?')
    await win.waitForTimeout(300)
    await shot(win, 'shortcuts')
    await win.keyboard.press('Escape')

    // Phase 6: Settings → Phone & remote (a fake Tailscale in fixtures mode),
    // with the pairing QR code; then the phone app itself, paired with that
    // code, at a phone's size (served by the app on 127.0.0.1). If the local
    // port is taken (the installed app running with phone access on, say),
    // this run's app uses the first free one of a few others instead.
    const port = await freePort([47822, 47832, 47842, 47852])
    await win.evaluate(async (p) => {
      const s = await window.studio.getSettings()
      await window.studio.updateSettings({ phone: { ...s.phone, port: p } })
    }, port)
    await win.evaluate(() => window.studio.phoneStart())
    const pairing = await win.evaluate(() => window.studio.phonePair())
    await go(win, 'settings')
    await win.evaluate(() => document.querySelector('[data-menu-item="phone"]')?.click())
    await win.waitForSelector('[data-pairing] svg')
    await win.waitForTimeout(900)
    await shot(win, 'settings-phone')
    const status = await win.evaluate(() => window.studio.phoneStatus())
    // Playwright's Chromium, or Chrome / Edge (as the browser tests).
    let browser
    for (const channel of [undefined, 'chrome', 'msedge']) {
      browser = await chromium.launch(channel ? { channel } : {}).catch(() => undefined)
      if (browser) break
    }
    if (!browser)
      throw new Error('No browser for the phone screenshots (Chromium, Chrome or Edge).')
    try {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 2,
        isMobile: true,
        hasTouch: true,
        colorScheme: 'dark',
        timezoneId: 'UTC'
      })
      const phone = await ctx.newPage()
      phone.on('pageerror', (e) => problems.push(`phone pageerror: ${e.message}`))
      await phone.goto(`http://${status.listening}/#pair=${pairing.code}`)
      await phone.getByRole('button', { name: 'Pair this phone' }).click()
      await phone.waitForSelector('[data-phone-chats]')
      await phone.waitForTimeout(800)
      await shot(phone, 'phone-chats')
      await phone.locator('[data-phone-chat]').first().click()
      await phone.waitForSelector('[data-chat]')
      await phone.waitForTimeout(1200)
      await shot(phone, 'phone-chat')
      await phone.getByRole('button', { name: 'Back to chats' }).click()
      await phone.locator('[data-phone-tab="gallery"]').click()
      await phone.waitForSelector('[data-phone-tile] img')
      await phone.waitForTimeout(1200)
      await shot(phone, 'phone-gallery')
    } finally {
      await browser.close()
      await win.evaluate(() => window.studio.phoneStop())
    }

    // After the phone (its chat list stays as it was): 1.11's Files page and
    // Settings → File access, the providers' settings, the Batch page, the
    // viewer's print guides, the Create picker's video models and, last (it
    // adds a chat to the sidebar), 1.12's file card.
    const settingsAt = async (id) => {
      await go(win, 'settings')
      await win.evaluate((i) => document.querySelector(`[data-menu-item="${i}"]`)?.click(), id)
      await win.waitForTimeout(900)
    }
    // A toast (e.g. "Added 6 starter print sizes") is gone before the next shot.
    const noToasts = () =>
      win
        .locator('[data-sonner-toast]')
        .first()
        .waitFor({ state: 'detached', timeout: 15_000 })
        .catch(() => {})
    await go(win, 'files')
    await win.locator('[data-rail-folder]', { hasText: 'Art' }).first().click()
    await win.getByRole('radio', { name: 'Grid' }).click()
    await win.locator('[data-file-name="fox.png"]').first().click()
    await win.locator('[data-preview-image]').first().waitFor()
    await win.waitForTimeout(900)
    await shot(win, 'files')

    await settingsAt('files')
    const aiSwitch = win.getByRole('switch', { name: 'The AI may read Art' })
    if ((await aiSwitch.getAttribute('aria-checked')) !== 'true') await aiSwitch.click()
    await win.locator('[aria-label="The AI may read Art"][aria-checked="true"]').waitFor()
    await win.waitForTimeout(600)
    await shot(win, 'settings-file-access')

    await settingsAt('account-custom')
    await shot(win, 'settings-endpoints')
    await settingsAt('account-models')
    await shot(win, 'settings-models')

    await go(win, 'batch')
    await win.locator('[data-batch-job]').first().click()
    await win.locator('[data-batch-rows]').first().waitFor()
    await win.waitForTimeout(900)
    await shot(win, 'batch')

    await settingsAt('library')
    await win.getByRole('button', { name: 'Add starter print sizes' }).click()
    await win.locator('[data-print-size]').first().waitFor()
    await go(win, 'home')
    await win
      .locator('[data-main-sidebar]')
      .locator('[data-sidebar-section="pinned"]')
      .getByText('Mascot: friendly fox barista')
      .click()
    await win.waitForSelector('[data-image-card="done"] img')
    await win
      .locator('[data-image-card="done"]')
      .first()
      .locator('button[aria-label="Open full size"]')
      .first()
      .dispatchEvent('click')
    await win.locator('[data-viewer-stage]').waitFor()
    await win.getByRole('button', { name: 'Print guides' }).click()
    const guideSize = win.getByRole('combobox', { name: 'Print size for the guides' })
    await guideSize.selectOption({ index: 1 })
    await win.locator('[data-print-guides]').waitFor()
    await noToasts()
    await win.waitForTimeout(900)
    await shot(win, 'print-guides')
    await win.keyboard.press('Escape')
    await win.waitForTimeout(300)

    // Google video: the Create picker's Video tab (Gemini Omni and its prices).
    await win.locator('[data-composer] [data-model-picker="image+video"]').click()
    await win.getByRole('tab', { name: 'Video' }).click()
    await win.waitForTimeout(500)
    await shot(win, 'video-picker', { keepMouse: true })
    await win.keyboard.press('Escape')

    // A file card waiting for Send, as a close-up: the fake server's scripted
    // call (a test-only line in the message) asks to read Art/notes.md.
    await go(win, 'home')
    await win
      .getByRole('textbox', { name: 'Message' })
      .fill(
        'Which card ideas are in my notes?\nfcall@0 read_file {"folder":"Art","path":"notes.md","from":null}'
      )
    await win.keyboard.press('Control+Enter')
    const fileCard = win.locator('[data-file-card]').first()
    await fileCard.waitFor({ timeout: 30_000 })
    // The whole tool row (its title is above the card's own body).
    const fileRow = win.locator('[data-tool-card]', { has: fileCard }).last()
    await fileRow.evaluate((el) => el.scrollIntoView({ block: 'center' }))
    await noToasts()
    await win.waitForTimeout(900)
    await shot(win, 'file-card', { around: fileRow })
    await fileCard.getByRole('button', { name: 'Cancel' }).click()
  } finally {
    failures.push(...problems)
    await close()
  }
}

if (failures.length) {
  console.error(`Page errors while capturing:\n  ${failures.join('\n  ')}`)
  process.exitCode = 1
}
