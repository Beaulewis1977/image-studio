// Gallery performance on a big fake library (Phase 4). Runs the built app in
// fixtures mode with `--fixture-images=N` in a fresh temp folder (removed
// afterwards), and prints numbers only (no paths, no names).
//
//   npm run perf:gallery            (5,000 images)
//   npm run perf:gallery -- 20000
//
// Structure adapted from Claude Session Dashboard's scripts/perf/perf-ui.mjs
// (MIT, Copyright (c) 2026 Beau Lewis): Playwright's Electron launch, a
// long-task observer and frame timing.

/* global window, document, requestAnimationFrame, Image */
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const count = Number(process.argv[2] ?? 5000)
const require = createRequire(join(root, 'package.json'))
const { _electron: electron } = require('playwright')
const dir = mkdtempSync(join(tmpdir(), 'studio-perf-'))
const mb = (k) => Math.round(k / 1024)
const r = { images: count }

const t0 = Date.now()
const app = await electron.launch({
  executablePath: require('electron'),
  args: [root, '--fixtures', `--fixture-images=${count}`],
  env: { ...process.env, STUDIO_FIXTURES: '1', STUDIO_FIXTURES_DIR: dir },
  timeout: 600_000
})
try {
  const win = await app.firstWindow()
  await win.setViewportSize({ width: 1360, height: 860 }).catch(() => {})
  await win.locator('[data-loaded]').waitFor({ timeout: 600_000 })
  r.firstRunWithLibraryMs = Date.now() - t0

  // Long tasks from here on.
  await win.evaluate(() => {
    window.__lt = []
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) window.__lt.push(e.duration)
    }).observe({ type: 'longtask' })
  })

  // Index: search and filters round trip from the window (main process query + IPC).
  r.query = await win.evaluate(async () => {
    const time = async (q) => {
      const s = performance.now()
      const res = await window.studio.queryGallery(q)
      return {
        roundTripMs: Math.round(performance.now() - s),
        indexMs: res.tookMs,
        cards: res.cards.length
      }
    }
    await time({}) // warm
    return {
      all: await time({}),
      search: await time({ search: 'red fox detailed' }),
      filters: await time({
        filters: { favorites: true, tags: ['brand'] }
      }),
      searchAndFilters: await time({ search: 'harbor', filters: { minRating: 2 }, sort: 'name' })
    }
  })

  // Open the gallery: first tile picture shown (cold thumbnail cache).
  const open0 = Date.now()
  await win
    .locator('[data-main-sidebar]')
    .getByRole('button', { name: /^Gallery/ })
    .click()
  await win.locator('[data-gallery-grid] [role="gridcell"]').first().waitFor()
  r.firstGridPaintMs = Date.now() - open0
  await win.waitForFunction(
    () => {
      const imgs = [...document.querySelectorAll('[data-gallery-grid] img')]
      return imgs.length > 0 && imgs.every((i) => i.complete)
    },
    null,
    { timeout: 120_000 }
  )
  r.firstScreenThumbnailsColdMs = Date.now() - open0

  // Thumbnails: 200 made from scratch (cold), then the same 200 from the cache.
  r.thumbnails = await win.evaluate(async () => {
    const res = await window.studio.queryGallery({})
    const ids = res.cards.slice(-200).map((c) => c.id)
    const load = (id) =>
      new Promise((done) => {
        const img = new Image()
        img.onload = img.onerror = () => done()
        img.src = `studio-asset://${id}/thumb-256?r=${Math.random()}`
      })
    let s = performance.now()
    await Promise.all(ids.map(load))
    const cold = performance.now() - s
    s = performance.now()
    await Promise.all(ids.map(load))
    const warm = performance.now() - s
    return {
      coldPerSecond: Math.round((ids.length / cold) * 1000),
      cachedPerSecond: Math.round((ids.length / warm) * 1000)
    }
  })

  // Scrolling top to bottom: frame times and long tasks (a fling of 1,200 px per frame).
  const fling = () =>
    win.evaluate(async () => {
      const el = document.querySelector('[data-gallery-grid]')
      el.scrollTop = 0
      await new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(d)))
      window.__lt = []
      const frames = []
      let last = performance.now()
      const start = last
      while (el.scrollTop + el.clientHeight < el.scrollHeight - 2) {
        el.scrollTop += 1200
        await new Promise((d) => requestAnimationFrame(d))
        const now = performance.now()
        frames.push(now - last)
        last = now
      }
      frames.sort((a, b) => a - b)
      const avg = frames.reduce((a, b) => a + b, 0) / frames.length
      return {
        frames: frames.length,
        totalMs: Math.round(performance.now() - start),
        avgFps: Math.round(1000 / avg),
        p95FrameMs: Math.round(frames[Math.floor(frames.length * 0.95)]),
        maxFrameMs: Math.round(frames[frames.length - 1]),
        longTasks: window.__lt.length,
        longestTaskMs: Math.round(Math.max(0, ...window.__lt))
      }
    })
  r.scrollFirst = await fling()
  // Let the visible thumbnails settle, then scroll again (cache warm for what was seen).
  await win.waitForTimeout(1500)
  r.scrollAgain = await fling()

  // Keyboard: Ctrl+End to the last image, and its tile on screen.
  await win.locator('[data-gallery-grid]').focus()
  const k0 = Date.now()
  await win.keyboard.press('Control+End')
  await win.waitForFunction(() => {
    const g = document.querySelector('[data-gallery-grid]')
    const id = g?.getAttribute('aria-activedescendant')
    return !!id && !!document.getElementById(id)
  })
  r.ctrlEndMs = Date.now() - k0

  const metrics = await app.evaluate(({ app: a }) => a.getAppMetrics())
  r.memoryMb = Object.fromEntries(
    metrics.map((m) => [
      `${m.type}${m.serviceName ? `:${m.serviceName}` : ''}#${m.pid}`,
      mb(m.memory.workingSetSize)
    ])
  )
  r.windowRendererMb = mb(
    Math.max(...metrics.filter((m) => m.type === 'Tab').map((m) => m.memory.workingSetSize))
  )
  // Memory again after 5 s idle (Chromium may let go of decoded images).
  await win.waitForTimeout(5000)
  const later = await app.evaluate(({ app: a }) => a.getAppMetrics())
  r.windowRendererAfterIdleMb = mb(
    Math.max(...later.filter((m) => m.type === 'Tab').map((m) => m.memory.workingSetSize))
  )
} finally {
  await app.close().catch(() => {})
}

// A second start on the same library: thumbnails already cached.
try {
  const s0 = Date.now()
  const again = await electron.launch({
    executablePath: require('electron'),
    args: [root, '--fixtures', `--fixture-images=${count}`],
    env: { ...process.env, STUDIO_FIXTURES: '1', STUDIO_FIXTURES_DIR: dir },
    timeout: 120_000
  })
  try {
    const win = await again.firstWindow()
    await win.setViewportSize({ width: 1360, height: 860 }).catch(() => {})
    await win.locator('[data-loaded]').waitFor({ timeout: 120_000 })
    r.warmStartToWindowMs = Date.now() - s0
    await win
      .locator('[data-main-sidebar]')
      .getByRole('button', { name: /^Gallery/ })
      .click()
    await win.waitForFunction(
      () => {
        const imgs = [...document.querySelectorAll('[data-gallery-grid] img')]
        return imgs.length > 0 && imgs.every((i) => i.complete)
      },
      null,
      { timeout: 60_000 }
    )
    r.warmStartToGalleryThumbnailsMs = Date.now() - s0
  } finally {
    await again.close().catch(() => {})
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
// The targets (Phase 4's plan): checked here, not in `npm run check`, so a
// busy PC can't make the unit tests flaky. A miss sets the exit code.
const targets = [
  ['index search (ms)', r.query?.search?.indexMs, 50],
  ['index search + filters (ms)', r.query?.searchAndFilters?.indexMs, 50],
  ['window memory after idle (MB)', r.windowRendererAfterIdleMb, 400]
]
r.targets = Object.fromEntries(
  targets.map(([name, value, limit]) => [
    name,
    { value, limit, pass: typeof value === 'number' && value < limit }
  ])
)
console.log(JSON.stringify(r, null, 2))
const missed = targets.filter(([name]) => !r.targets[name].pass).map(([name]) => name)
if (missed.length) {
  console.error(`Missed: ${missed.join(', ')}`)
  process.exitCode = 1
}
